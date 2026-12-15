//! Phase 2 Agent IPC bridge: streaming `Channel<DesktopStreamPacket>`, oneshot approval & ask-user
//! handlers, model catalog, session persistence, and checkpoint diff / undo.

use std::str::FromStr;
use std::sync::Arc;

use openmi_checkpoints::CheckpointStore;
use openmi_client::diff::render_latest_checkpoint_diff;
use openmi_client::session::build_session_with_options;
use openmi_client::session_store::{SavedSession, SessionStore};
use openmi_core::catalog::{fetch_models_with_fallback, ModelInfo};
use openmi_core::events::AgentEvent;
use openmi_core::permissions::{ApprovalDecision, PermissionMode};
use openmi_core::session::ImageAttachment;
use openmi_core::{ProxyConfig, ReasoningEffort};
use openmi_platform::AppPaths;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::state::{
    AppState, DesktopApprovalHandler, DesktopAskUserHandler, DesktopStreamPacket,
};

#[derive(Debug, Clone, Deserialize)]
pub struct ImageAttachmentInput {
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SendMessageInput {
    pub prompt: String,
    pub model: Option<String>,
    pub permission_mode: Option<String>,
    pub plan_mode: Option<bool>,
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub attachments: Vec<ImageAttachmentInput>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionSummary {
    pub id: String,
    pub model: String,
    pub cwd: String,
    pub updated_at: u64,
    pub message_count: usize,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckpointSummary {
    pub count: usize,
    pub latest_files: Vec<String>,
    pub diff: String,
}

#[tauri::command]
pub async fn agent_send_message(
    state: State<'_, AppState>,
    input: SendMessageInput,
    on_event: Channel<DesktopStreamPacket>,
) -> Result<(), String> {
    let tokens = state.valid_tokens().await?;
    let cwd = state.current_workspace();

    let perm_mode = input
        .permission_mode
        .as_deref()
        .and_then(|s| PermissionMode::from_str(s).ok())
        .unwrap_or_else(|| {
            *state
                .permission_mode
                .lock()
                .unwrap_or_else(|e| e.into_inner())
        });

    let plan_mode = input.plan_mode.unwrap_or_else(|| {
        *state.plan_mode.lock().unwrap_or_else(|e| e.into_inner())
    });

    let model_id = input
        .model
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| {
            let current = state.model.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if current.is_empty() {
                "openai/gpt-4o-mini".to_string()
            } else {
                current
            }
        });

    let effort_str = input.reasoning_effort.unwrap_or_else(|| {
        state
            .reasoning_effort
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    });
    let effort = match effort_str.trim().to_ascii_lowercase().as_str() {
        "low" => ReasoningEffort::Low,
        "medium" | "med" => ReasoningEffort::Medium,
        "high" => ReasoningEffort::High,
        _ => ReasoningEffort::default(),
    };

    // Persist preferences in AppState.
    *state
        .permission_mode
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = perm_mode;
    *state.plan_mode.lock().unwrap_or_else(|e| e.into_inner()) = plan_mode;
    *state.model.lock().unwrap_or_else(|e| e.into_inner()) = model_id.clone();
    *state
        .reasoning_effort
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = effort_str;

    let approval_handler = Arc::new(DesktopApprovalHandler {
        pending: Arc::clone(&state.pending_approvals),
        on_event: on_event.clone(),
    });
    let ask_user_handler = Arc::new(DesktopAskUserHandler {
        pending: Arc::clone(&state.pending_ask_users),
        on_event: on_event.clone(),
    });

    let base_url = tokens
        .api_base_url
        .clone()
        .unwrap_or_else(|| state.api_base_url());
    let proxy_cfg = ProxyConfig {
        endpoint: format!("{}/functions/v1/chat", base_url.trim_end_matches('/')),
        bearer_token: tokens.access_token.clone(),
    };

    let cancel = CancellationToken::new();
    {
        let mut active = state
            .active_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = active.replace(cancel.clone()) {
            prev.cancel();
        }
    }

    // Begin a fresh checkpoint run so any file writes in this turn can be diffed/undone together.
    if let Ok(mut cp) = state.checkpoints.lock() {
        cp.begin_run();
    }

    let mut session_guard = state.agent_session.lock().await;
    if session_guard
        .as_ref()
        .map(|s| s.workspace_root() != cwd.as_path())
        .unwrap_or(true)
    {
        let built = build_session_with_options(
            &cwd,
            &model_id,
            perm_mode,
            Arc::clone(&state.checkpoints),
            approval_handler.clone(),
            Some(proxy_cfg.clone()),
        )
        .map_err(|e| format!("Failed to initialize agent session: {e}"))?;
        *session_guard = Some(built);
    }

    let session = session_guard
        .as_mut()
        .ok_or_else(|| "Agent session missing".to_string())?;
    session.set_model(model_id.clone());
    session.set_permission_mode(perm_mode);
    session.set_plan_mode(plan_mode);
    session.set_reasoning_effort(effort);
    session.set_approval_handler(approval_handler);
    session.set_ask_user_handler(ask_user_handler);
    session.set_proxy_config(Some(proxy_cfg));

    let attachments: Vec<ImageAttachment> = input
        .attachments
        .into_iter()
        .enumerate()
        .map(|(i, a)| ImageAttachment {
            mime_type: a.mime_type,
            data_base64: a.data_base64,
            label: format!("attachment-{}", i + 1),
        })
        .collect();

    let (tx, mut rx) = mpsc::channel::<AgentEvent>(128);
    let forward_channel = on_event.clone();
    let forwarder = tokio::spawn(async move {
        while let Some(event) = rx.recv().await {
            let _ = forward_channel.send(DesktopStreamPacket::Agent { event });
        }
    });

    let history_before = session.history().len();
    let mut turn_result = session
        .run_turn_with_attachments(&input.prompt, attachments.clone(), tx.clone(), cancel.clone())
        .await;

    let mut refreshed_session_ok = false;
    if matches!(turn_result, Err(openmi_core::CoreError::Unauthorized)) {
        if let Ok(refreshed) = state
            .force_refresh_tokens(Some(&tokens.access_token))
            .await
        {
            refreshed_session_ok = true;
            let refreshed_base = refreshed
                .api_base_url
                .clone()
                .unwrap_or_else(|| state.api_base_url());
            session.set_proxy_config(Some(ProxyConfig {
                endpoint: format!(
                    "{}/functions/v1/chat",
                    refreshed_base.trim_end_matches('/')
                ),
                bearer_token: refreshed.access_token,
            }));
            // Avoid duplicating the user prompt if step 1 failed before any assistant reply.
            if session.history().len() == history_before + 1 {
                let mut h = session.history().to_vec();
                h.pop();
                session.set_history(h);
            }
            turn_result = session
                .run_turn_with_attachments(&input.prompt, attachments, tx.clone(), cancel.clone())
                .await;
        }
    }
    drop(tx);

    let _ = forwarder.await;

    // Clear active cancellation token.
    {
        let mut active = state
            .active_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *active = None;
    }

    // Persist session snapshot to SessionStore.
    if let Ok(store) = SessionStore::default_store() {
        let session_id = state
            .active_session_id
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let snapshot = SessionStore::make_snapshot(
            session_id,
            model_id,
            cwd,
            session.history().to_vec(),
        );
        let _ = store.save(&snapshot);
    }

    turn_result.map_err(|e| match e {
        openmi_core::CoreError::Unauthorized => {
            if refreshed_session_ok {
                // Token refresh succeeded, so the user's Openmi login is still valid.
                // A repeated 401/403 from `/functions/v1/chat` indicates an upstream/provider
                // rejection (e.g. fallback model provider key/access error) — never clear tokens.
                "The AI provider rejected this request (HTTP 401/403). Your Openmi login is still active — please try again or switch models.".to_string()
            } else {
                // `force_refresh_tokens` already clears tokens when the refresh token is revoked
                // or missing; only trigger sign-out UI if tokens were actually cleared.
                let still_signed_in = state
                    .token_store
                    .load_tokens()
                    .ok()
                    .flatten()
                    .map(|t| !t.access_token.trim().is_empty())
                    .unwrap_or(false);
                if still_signed_in {
                    "Could not verify your session with the server. Please try again in a moment."
                        .to_string()
                } else {
                    "Your session has expired. Please sign in again.".to_string()
                }
            }
        }
        other => other.to_string(),
    })
}

#[tauri::command]
pub async fn agent_cancel_turn(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(cancel) = state
        .active_cancel
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    {
        cancel.cancel();
    }
    // Deny any waiting approvals / cancel pending ask-user prompts so the turn unblocks immediately.
    for (_, tx) in state
        .pending_approvals
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
    {
        let _ = tx.send(ApprovalDecision::Deny);
    }
    for (_, tx) in state
        .pending_ask_users
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
    {
        let _ = tx.send(None);
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_respond_approval(
    state: State<'_, AppState>,
    call_id: String,
    decision: String,
) -> Result<(), String> {
    let parsed = match decision.trim().to_ascii_lowercase().as_str() {
        "approve" | "allow" | "once" => ApprovalDecision::Approve,
        "approve_always" | "always" => ApprovalDecision::ApproveAlways,
        _ => ApprovalDecision::Deny,
    };
    let sender = state
        .pending_approvals
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&call_id);
    if let Some(tx) = sender {
        let _ = tx.send(parsed);
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_respond_ask_user(
    state: State<'_, AppState>,
    call_id: String,
    answer: Option<String>,
) -> Result<(), String> {
    let sender = state
        .pending_ask_users
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&call_id);
    if let Some(tx) = sender {
        let _ = tx.send(answer);
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_list_models(state: State<'_, AppState>) -> Result<Vec<ModelInfo>, String> {
    let tokens = state.valid_tokens().await?;
    let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
    let cache = paths.models_cache_file();
    let base = tokens
        .api_base_url
        .clone()
        .unwrap_or_else(|| state.api_base_url());
    let endpoint = format!("{base}/functions/v1/models");
    let models = fetch_models_with_fallback(
        Some(&endpoint),
        Some(&tokens.access_token),
        Some(&cache),
    )
    .await;
    Ok(models)
}

#[tauri::command]
pub async fn agent_new_chat(state: State<'_, AppState>) -> Result<String, String> {
    let new_id = SessionStore::new_session_id();
    *state
        .active_session_id
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = new_id.clone();
    let mut guard = state.agent_session.lock().await;
    *guard = None;
    if let Ok(mut cp) = state.checkpoints.lock() {
        *cp = CheckpointStore::new();
    }
    Ok(new_id)
}

#[tauri::command]
pub async fn agent_list_sessions(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<SessionSummary>, String> {
    let cwd = state.current_workspace();
    let store = SessionStore::default_store().map_err(|e| e.to_string())?;
    let list = store
        .list_recent(Some(&cwd), limit.unwrap_or(30))
        .map_err(|e| e.to_string())?;
    Ok(list
        .into_iter()
        .map(|s| {
            let preview = s
                .messages
                .iter()
                .find(|m| !m.content.trim().is_empty())
                .map(|m| m.content.chars().take(90).collect::<String>())
                .unwrap_or_else(|| "Empty chat".to_string());
            SessionSummary {
                id: s.id,
                model: s.model,
                cwd: s.cwd.display().to_string(),
                updated_at: s.updated_at,
                message_count: s.messages.len(),
                preview,
            }
        })
        .collect())
}

#[tauri::command]
pub async fn agent_load_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SavedSession, String> {
    let store = SessionStore::default_store().map_err(|e| e.to_string())?;
    let saved = store.load_by_id(&session_id).map_err(|e| e.to_string())?;
    *state
        .active_session_id
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = saved.id.clone();
    *state.model.lock().unwrap_or_else(|e| e.into_inner()) = saved.model.clone();
    if saved.cwd.exists() {
        *state
            .workspace_root
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = saved.cwd.clone();
    }
    let mut guard = state.agent_session.lock().await;
    if let Some(sess) = guard.as_mut() {
        sess.set_history(saved.messages.clone());
    } else {
        *guard = None;
    }
    Ok(saved)
}

#[tauri::command]
pub async fn agent_delete_session(session_id: String) -> Result<(), String> {
    let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
    let safe_id: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe_id.is_empty() {
        return Err("Invalid session ID".to_string());
    }
    let file = paths.sessions_dir().join(format!("{safe_id}.json"));
    if file.exists() {
        std::fs::remove_file(file).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn checkpoint_status(state: State<'_, AppState>) -> Result<CheckpointSummary, String> {
    let cwd = state.current_workspace();
    let cp = state
        .checkpoints
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let latest_files = cp
        .checkpoints()
        .last()
        .map(|c| {
            c.originals
                .keys()
                .map(|p| {
                    p.strip_prefix(&cwd)
                        .unwrap_or(p)
                        .display()
                        .to_string()
                })
                .collect()
        })
        .unwrap_or_default();
    let diff = render_latest_checkpoint_diff(&cp, &cwd);
    Ok(CheckpointSummary {
        count: cp.checkpoints().len(),
        latest_files,
        diff,
    })
}

#[tauri::command]
pub async fn checkpoint_undo(state: State<'_, AppState>) -> Result<usize, String> {
    let cp = state
        .checkpoints
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    cp.undo_run(None).map_err(|e| e.to_string())
}
