//! Phase 4 Openmi Cloud / Supabase Rust HTTP proxy.
//! All cloud calls execute in Rust via `reqwest` (rustls) so website CORS rules never block Desktop.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::AppState;

const MAX_PROOF_BYTES: usize = 5 * 1024 * 1024; // 5 MiB

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeConfig {
    pub captcha_enabled: bool,
    pub adblock_guard_enabled: bool,
    pub min_desktop_version: String,
    pub desktop_force_update: bool,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            captcha_enabled: true,
            adblock_guard_enabled: true,
            min_desktop_version: "1.0.0".to_string(),
            desktop_force_update: false,
        }
    }
}

#[tauri::command]
pub async fn cloud_get_config(state: State<'_, AppState>) -> Result<RuntimeConfig, String> {
    let base = state.api_base_url();
    let url = format!("{base}/functions/v1/cli-auth/config");
    let resp = state
        .http
        .get(&url)
        .header("apikey", state.anon_key())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(RuntimeConfig::default());
    }
    let val: serde_json::Value = resp.json().await.unwrap_or_default();
    Ok(RuntimeConfig {
        captcha_enabled: val
            .get("captcha_enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        adblock_guard_enabled: val
            .get("adblock_guard_enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        min_desktop_version: val
            .get("min_desktop_version")
            .and_then(|v| v.as_str())
            .unwrap_or("1.0.0")
            .to_string(),
        desktop_force_update: val
            .get("desktop_force_update")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
    })
}

/// Authenticated proxy to Openmi Supabase Edge Functions (`/functions/v1/<path>`).
/// Supports `credits`, `payments`, `providers`, `redeem`, `referrals`, `mobile-admin`, etc.
#[tauri::command]
pub async fn cloud_function_call(
    state: State<'_, AppState>,
    function_path: String,
    method: Option<String>,
    body: Option<serde_json::Value>,
    extra_headers: Option<std::collections::HashMap<String, String>>,
) -> Result<serde_json::Value, String> {
    let clean = function_path.trim().trim_start_matches('/');
    if clean.is_empty() || clean.contains("..") {
        return Err("Invalid function path".to_string());
    }
    let tokens = state.valid_tokens().await?;
    let base = state.api_base_url();
    let url = format!("{base}/functions/v1/{clean}");
    let req_method = match method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "PATCH" => reqwest::Method::PATCH,
        "DELETE" => reqwest::Method::DELETE,
        _ => reqwest::Method::GET,
    };

    let send_once = |bearer: &str| {
        let mut req = state
            .http
            .request(req_method.clone(), &url)
            .header("apikey", state.anon_key())
            .bearer_auth(bearer);

        if let Some(ref headers) = extra_headers {
            for (k, v) in headers {
                req = req.header(k, v);
            }
        }
        if let Some(ref b) = body {
            req = req.json(b);
        }
        req.send()
    };

    let mut resp = send_once(&tokens.access_token)
        .await
        .map_err(|e| format!("Cloud request failed: {e}"))?;
    if resp.status().as_u16() == 401 {
        if let Ok(refreshed) = state
            .force_refresh_tokens(Some(&tokens.access_token))
            .await
        {
            resp = send_once(&refreshed.access_token)
                .await
                .map_err(|e| format!("Cloud request failed: {e}"))?;
        }
    }
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let parsed: serde_json::Value =
        serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({ "raw": text }));

    if !status.is_success() {
        let msg = parsed
            .get("message")
            .or_else(|| parsed.get("error"))
            .and_then(|v| v.as_str())
            .unwrap_or(&text);
        return Err(format!("HTTP {} — {}", status.as_u16(), msg));
    }

    Ok(parsed)
}

/// Authenticated PostgREST call (`/rest/v1/<path>`) for notifications and user profile reads.
#[tauri::command]
pub async fn cloud_rest_call(
    state: State<'_, AppState>,
    rest_path: String,
    method: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let clean = rest_path.trim().trim_start_matches('/');
    if clean.is_empty() || clean.contains("..") {
        return Err("Invalid REST path".to_string());
    }
    let tokens = state.valid_tokens().await?;
    let base = state.api_base_url();
    let url = format!("{base}/rest/v1/{clean}");
    let req_method = match method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "POST" => reqwest::Method::POST,
        "PATCH" => reqwest::Method::PATCH,
        "DELETE" => reqwest::Method::DELETE,
        _ => reqwest::Method::GET,
    };

    let mut req = state
        .http
        .request(req_method, &url)
        .header("apikey", state.anon_key())
        .header("Prefer", "return=representation")
        .bearer_auth(&tokens.access_token);

    if let Some(b) = body {
        req = req.json(&b);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("REST request failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let parsed: serde_json::Value =
        serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({ "raw": text }));

    if !status.is_success() {
        return Err(format!("HTTP {} — {}", status.as_u16(), text));
    }
    Ok(parsed)
}

/// Probe an OpenAI-compatible BYOK provider's `/models` endpoint directly from Rust.
#[tauri::command]
pub async fn cloud_byok_probe_models(
    state: State<'_, AppState>,
    base_url: String,
    api_key: String,
) -> Result<Vec<String>, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Base URL must start with https:// or http://".to_string());
    }
    let url = format!("{trimmed}/models");
    let mut req = state.http.get(&url);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Failed to reach {url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Provider returned HTTP {} when probing /models",
            resp.status().as_u16()
        ));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid /models JSON: {e}"))?;
    let mut ids = Vec::new();
    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                ids.push(id.to_string());
            }
        }
    }
    ids.sort();
    Ok(ids)
}

/// Validate and submit proof-of-payment (PNG/JPEG/WEBP/PDF <= 5 MiB) to Openmi Cloud.
#[tauri::command]
pub async fn cloud_submit_payment_proof(
    state: State<'_, AppState>,
    reference_code: String,
    plan_id: String,
    file_name: String,
    mime_type: String,
    data_base64: String,
    note: Option<String>,
) -> Result<serde_json::Value, String> {
    let allowed = matches!(
        mime_type.trim().to_ascii_lowercase().as_str(),
        "image/png" | "image/jpeg" | "image/webp" | "application/pdf"
    );
    if !allowed {
        return Err("Proof of payment must be PNG, JPEG, WEBP, or PDF".to_string());
    }
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|_| "Invalid base64 file payload".to_string())?;
    if bytes.len() > MAX_PROOF_BYTES {
        return Err("Proof of payment must be 5 MB or smaller".to_string());
    }

    cloud_function_call(
        state,
        "payments".to_string(),
        Some("POST".to_string()),
        Some(serde_json::json!({
            "action": "submit_proof",
            "reference_code": reference_code.trim(),
            "plan_id": plan_id.trim(),
            "file_name": file_name.trim(),
            "mime_type": mime_type.trim(),
            "proof_base64": data_base64.trim(),
            "note": note.unwrap_or_default(),
        })),
        None,
    )
    .await
}

/// Fetch live 190+ currency exchange rates from `open.er-api.com` (base IDR).
#[tauri::command]
pub async fn cloud_fetch_exchange_rates(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let resp = state
        .http
        .get("https://open.er-api.com/v6/latest/IDR")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch exchange rates: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Exchange rate API returned HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())
}

/// Open an external HTTPS URL in the user's system browser (for SociaBuzz checkout, /verify, docs).
#[tauri::command]
pub fn cloud_open_external(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http:// and https:// URLs can be opened externally".to_string());
    }
    opener::open(trimmed).map_err(|e| format!("Failed to open browser: {e}"))
}
