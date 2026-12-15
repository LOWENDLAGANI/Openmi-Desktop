//! Shared desktop application state, secure credential storage, and oneshot IPC bridges.

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use openmi_checkpoints::CheckpointStore;
use openmi_client::auth::device_flow::{
    DeviceAuthClient, DEFAULT_API_BASE_URL, DEFAULT_SUPABASE_ANON_KEY,
};
use openmi_client::auth::store::{now_unix_secs, FileTokenStore, TokenSet, TokenStore};
use openmi_core::events::AgentEvent;
use openmi_core::permissions::{
    ApprovalDecision, ApprovalHandler, ApprovalRequest, AskUserHandler, AskUserRequest,
    PermissionMode,
};
use openmi_core::session::AgentSession;
use openmi_platform::{AppPaths, JobObject};
use portable_pty::MasterPty;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;

pub const KEYRING_SERVICE: &str = "app.openmi.desktop";
pub const KEYRING_ACCOUNT: &str = "auth_tokens";

/// Desktop-aware token store: uses Windows Credential Manager (`keyring` 4.2) on Windows
/// with automatic fallback to `FileTokenStore` (0600) on non-Windows or if keyring is unavailable.
pub struct DesktopTokenStore {
    fallback: FileTokenStore,
}

impl DesktopTokenStore {
    pub fn new() -> Result<Self, String> {
        let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
        paths.ensure_dirs().map_err(|e| e.to_string())?;
        let cred_path = paths.config_dir.join("desktop-credentials.json");
        Ok(Self {
            fallback: FileTokenStore::new(cred_path),
        })
    }

    /// Attempt to import existing Openmi CLI tokens (`%APPDATA%\openmi\credentials.json` or `~/.config/openmi/credentials.json`).
    pub fn import_cli_tokens(&self) -> Result<Option<TokenSet>, String> {
        let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
        let cli_store = FileTokenStore::new(paths.credentials_file());
        match cli_store.load().map_err(|e| e.to_string())? {
            Some(tokens) if !tokens.access_token.trim().is_empty() => {
                self.save_tokens(&tokens)?;
                Ok(Some(tokens))
            }
            _ => Ok(None),
        }
    }

    pub fn load_tokens(&self) -> Result<Option<TokenSet>, String> {
        #[cfg(windows)]
        {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
                if let Ok(raw) = entry.get_password() {
                    if let Ok(tokens) = serde_json::from_str::<TokenSet>(&raw) {
                        if !tokens.access_token.trim().is_empty() {
                            return Ok(Some(tokens));
                        }
                    }
                }
            }
        }
        self.fallback.load().map_err(|e| e.to_string())
    }

    pub fn save_tokens(&self, tokens: &TokenSet) -> Result<(), String> {
        #[cfg(windows)]
        {
            if let Ok(raw) = serde_json::to_string(tokens) {
                if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
                    if entry.set_password(&raw).is_ok() {
                        let _ = self.fallback.clear();
                        return Ok(());
                    }
                    // Windows Credential Manager rejects blobs > 2560 UTF-16 bytes (common for OAuth JWTs).
                    // Delete any previously stored stale credential so load_tokens() reads the newer fallback file.
                    let _ = entry.delete_credential();
                }
            }
        }
        self.fallback.save(tokens).map_err(|e| e.to_string())
    }

    pub fn clear_tokens(&self) -> Result<(), String> {
        #[cfg(windows)]
        {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
                let _ = entry.delete_credential();
            }
        }
        self.fallback.clear().map_err(|e| e.to_string())
    }
}

/// Interactive approval prompt forwarded to the Tauri frontend via `Channel` and resolved via `oneshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingApprovalPayload {
    pub call_id: String,
    pub tool_name: String,
    pub summary: String,
}

/// Interactive `ask_user` prompt forwarded to the Tauri frontend via `Channel` and resolved via `oneshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingAskUserPayload {
    pub call_id: String,
    pub question: String,
    pub options: Vec<String>,
    pub allow_custom: bool,
}

/// Envelope streamed from `agent_send_message` to the React UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DesktopStreamPacket {
    Agent { event: AgentEvent },
    ApprovalRequest { request: PendingApprovalPayload },
    AskUserRequest { request: PendingAskUserPayload },
}

/// Bridges `openmi_core::permissions::ApprovalHandler` to the React UI over a `oneshot` channel.
pub struct DesktopApprovalHandler {
    pub pending: Arc<Mutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>>,
    pub on_event: Channel<DesktopStreamPacket>,
}

#[async_trait]
impl ApprovalHandler for DesktopApprovalHandler {
    async fn request_approval(&self, req: ApprovalRequest) -> ApprovalDecision {
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            guard.insert(req.call_id.clone(), tx);
        }
        let _ = self.on_event.send(DesktopStreamPacket::ApprovalRequest {
            request: PendingApprovalPayload {
                call_id: req.call_id.clone(),
                tool_name: req.tool_name,
                summary: req.summary,
            },
        });
        rx.await.unwrap_or(ApprovalDecision::Deny)
    }
}

/// Bridges `openmi_core::permissions::AskUserHandler` to the React UI over a `oneshot` channel.
pub struct DesktopAskUserHandler {
    pub pending: Arc<Mutex<HashMap<String, oneshot::Sender<Option<String>>>>>,
    pub on_event: Channel<DesktopStreamPacket>,
}

#[async_trait]
impl AskUserHandler for DesktopAskUserHandler {
    async fn ask_user(&self, req: AskUserRequest) -> Option<String> {
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            guard.insert(req.call_id.clone(), tx);
        }
        let _ = self.on_event.send(DesktopStreamPacket::AskUserRequest {
            request: PendingAskUserPayload {
                call_id: req.call_id.clone(),
                question: req.question,
                options: req.options,
                allow_custom: req.allow_custom,
            },
        });
        rx.await.unwrap_or(None)
    }
}

/// Live PTY session owned by the Rust host.
pub struct PtyHandle {
    pub master: Box<dyn MasterPty + Send>,
    pub writer: Box<dyn Write + Send>,
    pub job: Option<JobObject>,
    pub shell_name: String,
    pub cwd: PathBuf,
}

/// Central Tauri managed state.
pub struct AppState {
    pub http: reqwest::Client,
    pub token_store: DesktopTokenStore,
    pub workspace_root: Mutex<PathBuf>,
    pub active_session_id: Mutex<String>,
    pub permission_mode: Mutex<PermissionMode>,
    pub plan_mode: Mutex<bool>,
    pub model: Mutex<String>,
    pub reasoning_effort: Mutex<String>,
    pub agent_session: AsyncMutex<Option<AgentSession>>,
    pub checkpoints: Arc<Mutex<CheckpointStore>>,
    pub active_cancel: Mutex<Option<CancellationToken>>,
    pub pending_approvals: Arc<Mutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>>,
    pub pending_ask_users: Arc<Mutex<HashMap<String, oneshot::Sender<Option<String>>>>>,
    pub ptys: Mutex<HashMap<String, PtyHandle>>,
}

impl AppState {
    pub fn new() -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .user_agent(format!("openmi-desktop/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("failed to build HTTP client: {e}"))?;

        let token_store = DesktopTokenStore::new()?;
        let default_workspace = std::env::current_dir()
            .ok()
            .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("."));

        Ok(Self {
            http,
            token_store,
            workspace_root: Mutex::new(default_workspace),
            active_session_id: Mutex::new(uuid::Uuid::new_v4().to_string()),
            permission_mode: Mutex::new(PermissionMode::Trusted),
            plan_mode: Mutex::new(false),
            model: Mutex::new(String::new()),
            reasoning_effort: Mutex::new("auto".to_string()),
            agent_session: AsyncMutex::new(None),
            checkpoints: Arc::new(Mutex::new(CheckpointStore::new())),
            active_cancel: Mutex::new(None),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
            pending_ask_users: Arc::new(Mutex::new(HashMap::new())),
            ptys: Mutex::new(HashMap::new()),
        })
    }

    pub fn api_base_url(&self) -> String {
        if let Ok(Some(tokens)) = self.token_store.load_tokens() {
            if let Some(ref url) = tokens.api_base_url {
                if !url.trim().is_empty() {
                    return url.trim_end_matches('/').to_string();
                }
            }
        }
        std::env::var("OPENMI_API_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_API_BASE_URL.to_string())
            .trim_end_matches('/')
            .to_string()
    }

    pub fn anon_key(&self) -> String {
        std::env::var("OPENMI_SUPABASE_ANON_KEY")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SUPABASE_ANON_KEY.to_string())
    }

    /// Load the active token set, refreshing automatically if within 60 seconds of expiry.
    pub async fn valid_tokens(&self) -> Result<TokenSet, String> {
        let mut tokens = self
            .token_store
            .load_tokens()?
            .ok_or_else(|| "Not signed in. Please sign in first.".to_string())?;

        if tokens.access_token.trim().is_empty() {
            return Err("Not signed in. Please sign in first.".to_string());
        }

        let now = now_unix_secs();
        let effective_exp = if tokens.expires_at > 0 {
            tokens.expires_at
        } else {
            jwt_exp_unix_secs(&tokens.access_token).unwrap_or(0)
        };

        if effective_exp > 0 && now.saturating_add(60) >= effective_exp {
            if tokens.refresh_token.trim().is_empty() {
                if now >= effective_exp {
                    let _ = self.token_store.clear_tokens();
                    return Err("Your session has expired. Please sign in again.".to_string());
                }
                return Ok(tokens);
            }
            let base = tokens
                .api_base_url
                .clone()
                .unwrap_or_else(|| self.api_base_url());
            let client = DeviceAuthClient::new(&base).map_err(|e| e.to_string())?;
            match client.refresh_tokens(&tokens).await {
                Ok(refreshed) => {
                    tokens = refreshed;
                    let _ = self.token_store.save_tokens(&tokens);
                }
                Err(
                    openmi_client::auth::AuthError::Revoked
                    | openmi_client::auth::AuthError::MissingRefreshToken,
                ) => {
                    let _ = self.token_store.clear_tokens();
                    return Err("Your session has expired. Please sign in again.".to_string());
                }
                Err(err) => {
                    if now >= effective_exp {
                        return Err(format!(
                            "Your session has expired and could not be refreshed ({err}). Please sign in again."
                        ));
                    }
                }
            }
        }

        Ok(tokens)
    }

    /// Force a token refresh after an unexpected `401` response from the backend.
    pub async fn force_refresh_tokens(
        &self,
        failed_access_token: Option<&str>,
    ) -> Result<TokenSet, String> {
        let tokens = self
            .token_store
            .load_tokens()?
            .ok_or_else(|| "Your session has expired. Please sign in again.".to_string())?;

        if tokens.access_token.trim().is_empty() {
            return Err("Your session has expired. Please sign in again.".to_string());
        }

        // If another request already refreshed and persisted a newer access token, reuse it.
        if let Some(failed) = failed_access_token {
            let now = now_unix_secs();
            let effective_exp = if tokens.expires_at > 0 {
                tokens.expires_at
            } else {
                jwt_exp_unix_secs(&tokens.access_token).unwrap_or(0)
            };
            if tokens.access_token != failed
                && (effective_exp == 0 || now.saturating_add(60) < effective_exp)
            {
                return Ok(tokens);
            }
        }

        if tokens.refresh_token.trim().is_empty() {
            let _ = self.token_store.clear_tokens();
            return Err("Your session has expired. Please sign in again.".to_string());
        }

        let base = tokens
            .api_base_url
            .clone()
            .unwrap_or_else(|| self.api_base_url());
        let client = DeviceAuthClient::new(&base).map_err(|e| e.to_string())?;
        match client.refresh_tokens(&tokens).await {
            Ok(refreshed) => {
                let _ = self.token_store.save_tokens(&refreshed);
                Ok(refreshed)
            }
            Err(
                openmi_client::auth::AuthError::Revoked
                | openmi_client::auth::AuthError::MissingRefreshToken,
            ) => {
                let _ = self.token_store.clear_tokens();
                Err("Your session has expired. Please sign in again.".to_string())
            }
            Err(err) => Err(format!(
                "Your session has expired and could not be refreshed ({err}). Please sign in again."
            )),
        }
    }

    pub fn current_workspace(&self) -> PathBuf {
        self.workspace_root
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

/// Best-effort extraction of the `exp` claim (unix seconds) from an unverified JWT payload.
fn jwt_exp_unix_secs(token: &str) -> Option<u64> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    let payload_b64 = token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload_b64.trim_end_matches('=')).ok()?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get("exp").and_then(|v| v.as_u64()).filter(|&e| e > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn oneshot_approval_bridge_resolves_decision() {
        let map: Arc<Mutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = oneshot::channel();
        map.lock().unwrap().insert("call-1".into(), tx);

        let sender = map.lock().unwrap().remove("call-1").unwrap();
        sender.send(ApprovalDecision::Approve).unwrap();
        assert_eq!(rx.await.unwrap(), ApprovalDecision::Approve);
    }

    #[tokio::test]
    async fn oneshot_ask_user_bridge_resolves_answer() {
        let map: Arc<Mutex<HashMap<String, oneshot::Sender<Option<String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = oneshot::channel();
        map.lock().unwrap().insert("ask-1".into(), tx);

        let sender = map.lock().unwrap().remove("ask-1").unwrap();
        sender.send(Some("Use Tailwind v4".into())).unwrap();
        assert_eq!(rx.await.unwrap().as_deref(), Some("Use Tailwind v4"));
    }
}
