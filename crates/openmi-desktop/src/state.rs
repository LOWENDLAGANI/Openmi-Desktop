//! Shared Tauri 2 application state bridging `openmi-core`, `openmi-platform`,
//! and `openmi-checkpoints` with frontend IPC events.

use crate::settings::LocalSettings;
use async_trait::async_trait;
use openmi_checkpoints::manager::CheckpointManager;
use openmi_core::agent::AgentSession;
use openmi_core::sse::{ChatRequest, LlmClient, LlmError};
use openmi_core::types::{ApprovalDecision, ApprovalHandler, ApprovalRequest, TurnResponse};
use openmi_platform::pty::PtyTerminal;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;

/// Placeholder LLM client installed when a project opens before a turn starts;
/// replaced with a fresh authenticated `ProxySseClient` on every `send_turn`.
pub struct UnauthenticatedPlaceholderLlm;

#[async_trait]
impl LlmClient for UnauthenticatedPlaceholderLlm {
    async fn stream_completion(
        &self,
        _request: ChatRequest,
        _on_text_delta: &(dyn Fn(String) + Send + Sync),
        _cancel: CancellationToken,
    ) -> Result<TurnResponse, LlmError> {
        Err(LlmError::Unauthorized(
            "Sign in with Supabase before sending a turn.".to_string(),
        ))
    }
}

/// Interactive approval bridge resolving `Ask` and `Trusted` remote-write prompts via IPC.
pub struct TauriApprovalHandler {
    pending: Arc<StdMutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>>,
}

impl TauriApprovalHandler {
    pub fn new(pending: Arc<StdMutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>>) -> Self {
        Self { pending }
    }
}

#[async_trait]
impl ApprovalHandler for TauriApprovalHandler {
    async fn request_approval(&self, req: ApprovalRequest) -> ApprovalDecision {
        let (tx, rx) = oneshot::channel();
        {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(req.call_id.clone(), tx);
        }
        rx.await.unwrap_or(ApprovalDecision::Deny {
            reason: Some("Approval request cancelled".to_string()),
        })
    }
}

/// Active project context (one open project folder at a time).
pub struct ActiveProject {
    pub canonical_root: PathBuf,
    pub session: Arc<AsyncMutex<AgentSession>>,
    pub terminal: Arc<PtyTerminal>,
    pub checkpoints: CheckpointManager,
    pub pty_pump_cancel: CancellationToken,
}

/// Global Tauri-managed application state.
pub struct DesktopState {
    pub settings_path: PathBuf,
    pub settings: StdMutex<LocalSettings>,
    pub active_project: AsyncMutex<Option<ActiveProject>>,
    pub active_turn_cancel: StdMutex<Option<CancellationToken>>,
    pub pending_approvals: Arc<StdMutex<HashMap<String, oneshot::Sender<ApprovalDecision>>>>,
}

impl DesktopState {
    pub fn new() -> Self {
        let settings_path = LocalSettings::default_path();
        let settings = LocalSettings::load(&settings_path);
        Self {
            settings_path,
            settings: StdMutex::new(settings),
            active_project: AsyncMutex::new(None),
            active_turn_cancel: StdMutex::new(None),
            pending_approvals: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    pub fn cancel_active_turn(&self) {
        if let Some(tok) = self
            .active_turn_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            tok.cancel();
        }
        // Deny any pending approval waiters so blocked turns exit promptly.
        let mut map = self
            .pending_approvals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for (_, tx) in map.drain() {
            let _ = tx.send(ApprovalDecision::Deny {
                reason: Some("Turn cancelled by user".to_string()),
            });
        }
    }
}

impl Default for DesktopState {
    fn default() -> Self {
        Self::new()
    }
}
