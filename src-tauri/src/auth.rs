//! Authentication Tauri commands: device-code login, email/password login & signup,
//! loopback PKCE S256 OAuth (Google & GitHub), token refresh, CLI import, and Bind Account.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use openmi_client::auth::device_flow::{
    DeviceAuthClient, DeviceStartResponse, DEFAULT_API_BASE_URL,
};
use openmi_client::auth::store::{now_unix_secs, TokenSet};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSessionView {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub api_base_url: String,
    pub expires_at: u64,
}

impl AuthSessionView {
    fn signed_out(api_base_url: String) -> Self {
        Self {
            signed_in: false,
            user_id: None,
            email: None,
            api_base_url,
            expires_at: 0,
        }
    }

    fn from_tokens(t: &TokenSet) -> Self {
        Self {
            signed_in: !t.access_token.trim().is_empty(),
            user_id: t.user_id.clone(),
            email: t.email.clone(),
            api_base_url: t
                .api_base_url
                .clone()
                .unwrap_or_else(|| DEFAULT_API_BASE_URL.to_string()),
            expires_at: t.expires_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevicePollView {
    pub status: String,
    pub session: Option<AuthSessionView>,
}

#[tauri::command]
pub async fn auth_get_session(state: State<'_, AppState>) -> Result<AuthSessionView, String> {
    let base = state.api_base_url();
    match state.valid_tokens().await {
        Ok(tokens) => Ok(AuthSessionView::from_tokens(&tokens)),
        Err(_) => Ok(AuthSessionView::signed_out(base)),
    }
}

#[tauri::command]
pub async fn auth_import_cli(state: State<'_, AppState>) -> Result<AuthSessionView, String> {
    let base = state.api_base_url();
    match state.token_store.import_cli_tokens()? {
        Some(tokens) => Ok(AuthSessionView::from_tokens(&tokens)),
        None => Ok(AuthSessionView::signed_out(base)),
    }
}

#[tauri::command]
pub async fn auth_logout(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(Some(tokens)) = state.token_store.load_tokens() {
        let access = tokens.access_token.trim();
        if !access.is_empty() {
            let base = state.api_base_url();
            let url = format!("{base}/auth/v1/logout?scope=local");
            let _ = state
                .http
                .post(&url)
                .header("apikey", state.anon_key())
                .bearer_auth(access)
                .json(&serde_json::json!({}))
                .send()
                .await;
        }
    }
    state.token_store.clear_tokens()?;
    let mut sess = state.agent_session.lock().await;
    *sess = None;
    Ok(())
}

#[tauri::command]
pub async fn auth_refresh(state: State<'_, AppState>) -> Result<AuthSessionView, String> {
    let tokens = state.valid_tokens().await?;
    Ok(AuthSessionView::from_tokens(&tokens))
}

#[tauri::command]
pub async fn auth_device_start(
    state: State<'_, AppState>,
    open_browser: Option<bool>,
) -> Result<DeviceStartResponse, String> {
    let base = state.api_base_url();
    let client = DeviceAuthClient::new(&base).map_err(|e| e.to_string())?;
    let start = client
        .start_device_flow_with_client_type(Some("desktop"))
        .await
        .map_err(|e| e.to_string())?;
    if open_browser.unwrap_or(true) {
        let _ = opener::open(&start.verify_url);
    }
    Ok(start)
}

#[tauri::command]
pub async fn auth_device_poll(
    state: State<'_, AppState>,
    device_code: String,
) -> Result<DevicePollView, String> {
    let base = state.api_base_url();
    let client = DeviceAuthClient::new(&base).map_err(|e| e.to_string())?;
    let poll = client.poll_once(&device_code).await.map_err(|e| e.to_string())?;

    if poll.status == "approved" {
        if let Some(access_token) = poll.access_token {
            let tokens = TokenSet {
                access_token,
                refresh_token: poll.refresh_token.unwrap_or_default(),
                expires_at: poll.expires_at.unwrap_or_else(|| now_unix_secs() + 3600),
                api_base_url: Some(base),
                user_id: poll.user.as_ref().and_then(|u| u.id.clone()),
                email: poll.user.as_ref().and_then(|u| u.email.clone()),
            };
            state.token_store.save_tokens(&tokens)?;
            return Ok(DevicePollView {
                status: "approved".to_string(),
                session: Some(AuthSessionView::from_tokens(&tokens)),
            });
        }
    }

    Ok(DevicePollView {
        status: poll.status,
        session: None,
    })
}

#[derive(Debug, Deserialize)]
struct GoTrueAuthResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    expires_at: Option<u64>,
    user: Option<GoTrueUser>,
    error_description: Option<String>,
    msg: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoTrueUser {
    id: Option<String>,
    email: Option<String>,
}

#[tauri::command]
pub async fn auth_email_login(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<AuthSessionView, String> {
    let base = state.api_base_url();
    let url = format!("{base}/auth/v1/token?grant_type=password");
    let resp = state
        .http
        .post(&url)
        .header("apikey", state.anon_key())
        .json(&serde_json::json!({
            "email": email.trim(),
            "password": password,
        }))
        .send()
        .await
        .map_err(|e| format!("Login request failed: {e}"))?;

    let status = resp.status();
    let payload: GoTrueAuthResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid auth response: {e}"))?;

    if !status.is_success() {
        let msg = payload
            .error_description
            .or(payload.msg)
            .or(payload.message)
            .unwrap_or_else(|| format!("Login failed ({status})"));
        return Err(msg);
    }

    let access_token = payload
        .access_token
        .ok_or_else(|| "Missing access token from server".to_string())?;
    let tokens = TokenSet {
        access_token,
        refresh_token: payload.refresh_token.unwrap_or_default(),
        expires_at: payload
            .expires_at
            .unwrap_or_else(|| now_unix_secs() + payload.expires_in.unwrap_or(3600)),
        api_base_url: Some(base),
        user_id: payload.user.as_ref().and_then(|u| u.id.clone()),
        email: payload
            .user
            .as_ref()
            .and_then(|u| u.email.clone())
            .or_else(|| Some(email.trim().to_string())),
    };
    state.token_store.save_tokens(&tokens)?;
    Ok(AuthSessionView::from_tokens(&tokens))
}

#[tauri::command]
pub async fn auth_email_signup(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<serde_json::Value, String> {
    let base = state.api_base_url();
    let url = format!("{base}/auth/v1/signup");
    let resp = state
        .http
        .post(&url)
        .header("apikey", state.anon_key())
        .json(&serde_json::json!({
            "email": email.trim(),
            "password": password,
        }))
        .send()
        .await
        .map_err(|e| format!("Signup request failed: {e}"))?;

    let status = resp.status();
    let payload: GoTrueAuthResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid signup response: {e}"))?;

    if !status.is_success() {
        let msg = payload
            .error_description
            .or(payload.msg)
            .or(payload.message)
            .unwrap_or_else(|| format!("Signup failed ({status})"));
        return Err(msg);
    }

    if let Some(access_token) = payload.access_token {
        let tokens = TokenSet {
            access_token,
            refresh_token: payload.refresh_token.unwrap_or_default(),
            expires_at: payload
                .expires_at
                .unwrap_or_else(|| now_unix_secs() + payload.expires_in.unwrap_or(3600)),
            api_base_url: Some(base),
            user_id: payload.user.as_ref().and_then(|u| u.id.clone()),
            email: payload
                .user
                .as_ref()
                .and_then(|u| u.email.clone())
                .or_else(|| Some(email.trim().to_string())),
        };
        state.token_store.save_tokens(&tokens)?;
        return Ok(serde_json::json!({
            "confirmed": true,
            "session": AuthSessionView::from_tokens(&tokens),
        }));
    }

    Ok(serde_json::json!({
        "confirmed": false,
        "message": "Check your email inbox to confirm your account, then sign in.",
    }))
}

/// Generate a RFC 7636 PKCE S256 (verifier, challenge) pair.
pub fn generate_pkce_pair() -> (String, String) {
    let mut buf = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut buf);
    let verifier = URL_SAFE_NO_PAD.encode(buf);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(digest);
    (verifier, challenge)
}

/// Loopback PKCE S256 OAuth flow for Google and GitHub via the system browser.
#[tauri::command]
pub async fn auth_oauth_pkce_start(
    state: State<'_, AppState>,
    provider: String,
) -> Result<AuthSessionView, String> {
    let prov = match provider.trim().to_ascii_lowercase().as_str() {
        "google" => "google",
        "github" => "github",
        other => return Err(format!("Unsupported OAuth provider: {other}")),
    };

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind local OAuth callback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let redirect_to = format!("http://127.0.0.1:{port}/auth/callback");

    let (code_verifier, code_challenge) = generate_pkce_pair();
    let base = state.api_base_url();

    let mut auth_url = url::Url::parse(&format!("{base}/auth/v1/authorize"))
        .map_err(|e| e.to_string())?;
    auth_url
        .query_pairs_mut()
        .append_pair("provider", prov)
        .append_pair("redirect_to", &redirect_to)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "s256");

    opener::open(auth_url.as_str()).map_err(|e| format!("Failed to open browser: {e}"))?;

    // Wait up to 3 minutes for the loopback redirect carrying `?code=...`.
    let code = tokio::time::timeout(std::time::Duration::from_secs(180), async {
        let (mut stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let path = first_line.split_whitespace().nth(1).unwrap_or("/");
        let parsed = url::Url::parse(&format!("http://127.0.0.1:{port}{path}"))
            .map_err(|e| e.to_string())?;

        let code = parsed
            .query_pairs()
            .find(|(k, _)| k == "code")
            .map(|(_, v)| v.into_owned());
        let err_desc = parsed
            .query_pairs()
            .find(|(k, _)| k == "error_description" || k == "error")
            .map(|(_, v)| v.into_owned());

        let html = if code.is_some() {
            "<html><body style='font-family:system-ui;background:#0e0e12;color:#e7e4f0;display:flex;align-items:center;justify-content:center;height:100vh'><div><h2>Signed in to Openmi Desktop</h2><p>You can close this tab and return to Openmi Desktop.</p></div></body></html>"
        } else {
            "<html><body style='font-family:system-ui;background:#0e0e12;color:#f97386;display:flex;align-items:center;justify-content:center;height:100vh'><div><h2>Sign-in could not complete</h2><p>Return to Openmi Desktop to try again.</p></div></body></html>"
        };
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            html.len(),
            html
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        let _ = stream.shutdown().await;

        if let Some(c) = code {
            Ok(c)
        } else {
            Err(err_desc.unwrap_or_else(|| "OAuth callback did not contain a code".to_string()))
        }
    })
    .await
    .map_err(|_| "Timed out waiting for browser sign-in".to_string())??;

    // Exchange PKCE auth_code + code_verifier for tokens.
    let exchange_url = format!("{base}/auth/v1/token?grant_type=pkce");
    let resp = state
        .http
        .post(&exchange_url)
        .header("apikey", state.anon_key())
        .json(&serde_json::json!({
            "auth_code": code,
            "code_verifier": code_verifier,
        }))
        .send()
        .await
        .map_err(|e| format!("PKCE token exchange failed: {e}"))?;

    let status = resp.status();
    let payload: GoTrueAuthResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid PKCE exchange response: {e}"))?;

    if !status.is_success() {
        let msg = payload
            .error_description
            .or(payload.msg)
            .or(payload.message)
            .unwrap_or_else(|| format!("OAuth sign-in failed ({status})"));
        return Err(msg);
    }

    let access_token = payload
        .access_token
        .ok_or_else(|| "Missing access token from OAuth exchange".to_string())?;
    let tokens = TokenSet {
        access_token,
        refresh_token: payload.refresh_token.unwrap_or_default(),
        expires_at: payload
            .expires_at
            .unwrap_or_else(|| now_unix_secs() + payload.expires_in.unwrap_or(3600)),
        api_base_url: Some(base),
        user_id: payload.user.as_ref().and_then(|u| u.id.clone()),
        email: payload.user.as_ref().and_then(|u| u.email.clone()),
    };
    state.token_store.save_tokens(&tokens)?;
    Ok(AuthSessionView::from_tokens(&tokens))
}

/// Bind an email/password to the currently authenticated account via GoTrue `PUT /auth/v1/user`.
#[tauri::command]
pub async fn auth_bind_account(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<AuthSessionView, String> {
    let mut tokens = state.valid_tokens().await?;
    let base = state.api_base_url();
    let url = format!("{base}/auth/v1/user");
    let resp = state
        .http
        .put(&url)
        .header("apikey", state.anon_key())
        .bearer_auth(&tokens.access_token)
        .json(&serde_json::json!({
            "email": email.trim(),
            "password": password,
        }))
        .send()
        .await
        .map_err(|e| format!("Bind account request failed: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to bind account: {body}"));
    }

    tokens.email = Some(email.trim().to_string());
    state.token_store.save_tokens(&tokens)?;
    Ok(AuthSessionView::from_tokens(&tokens))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_pair_is_valid_base64url() {
        let (v, c) = generate_pkce_pair();
        assert!(v.len() >= 43);
        assert_eq!(c.len(), 43);
        assert!(!v.contains('+') && !v.contains('/') && !v.contains('='));
        assert!(!c.contains('+') && !c.contains('/') && !c.contains('='));
    }
}
