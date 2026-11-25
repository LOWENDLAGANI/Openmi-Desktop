//! Tauri 2 IPC commands and event emitters for Openmi Desktop.

use crate::settings::LocalSettings;
use crate::state::{ActiveProject, DesktopState, TauriApprovalHandler, UnauthenticatedPlaceholderLlm};
use base64::Engine;
use openmi_checkpoints::diff::RunDiff;
use openmi_checkpoints::git_store::is_git_repo;
use openmi_checkpoints::manager::{CheckpointManager, RunSummary, UndoResult};
use openmi_core::agent::{AgentConfig, AgentSession};
use openmi_core::catalog::{AiModel, CreditStatus, SupabaseBackendClient};
use openmi_core::sse::ProxySseClient;
use openmi_core::types::{AgentEvent, ApprovalDecision, PermissionMode};
use openmi_platform::pty::ControlState;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

/// Event channel names emitted from Rust to the React workbench.
pub const EVENT_AGENT: &str = "openmi://agent-event";
pub const EVENT_PTY_OUTPUT: &str = "openmi://pty-output";
pub const EVENT_CONTROL_STATE: &str = "openmi://control-state";
pub const EVENT_RUN_CHECKPOINT_READY: &str = "openmi://run-checkpoint-ready";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectInfo {
    pub root: String,
    pub name: String,
    pub is_git: bool,
    pub shell: String,
    pub permission_mode: PermissionMode,
    pub control_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartTurnResponse {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunCheckpointReadyPayload {
    pub run_id: String,
    pub modified_count: usize,
}

#[tauri::command]
pub fn get_settings(state: State<'_, DesktopState>) -> Result<LocalSettings, String> {
    Ok(state
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

#[tauri::command]
pub fn acknowledge_full_access(state: State<'_, DesktopState>) -> Result<LocalSettings, String> {
    let mut settings = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    settings.full_access_acknowledged = true;
    settings.save(&state.settings_path)?;
    Ok(settings.clone())
}

#[tauri::command]
pub async fn set_permission_mode(
    mode: PermissionMode,
    state: State<'_, DesktopState>,
) -> Result<PermissionMode, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No project folder is currently open.".to_string())?;

    {
        let mut session = project.session.lock().await;
        session.set_permission_mode(mode);
    }

    let root_key = project.canonical_root.to_string_lossy().into_owned();
    {
        let mut settings = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        settings.set_permission_for_project(&root_key, mode);
        settings.save(&state.settings_path)?;
    }

    Ok(mode)
}

#[tauri::command]
pub async fn open_project(
    path: String,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<ProjectInfo, String> {
    // Cancel any running turn and cleanly tear down any previous project's PTY/JobObject.
    state.cancel_active_turn();
    {
        let mut active = state.active_project.lock().await;
        if let Some(prev) = active.take() {
            prev.pty_pump_cancel.cancel();
            prev.terminal.kill();
        }
    }

    let approval = Arc::new(TauriApprovalHandler::new(Arc::clone(
        &state.pending_approvals,
    )));
    let placeholder_llm = Arc::new(UnauthenticatedPlaceholderLlm);

    // Build session with Ask mode initially, then apply persisted per-project mode.
    let mut session = AgentSession::new(
        &path,
        AgentConfig::new("deepseek-chat", PermissionMode::Ask),
        placeholder_llm,
        approval,
    )
    .map_err(|e| e.to_string())?;

    let canonical_root = session.path_guard().root().to_path_buf();
    let root_str = canonical_root.to_string_lossy().into_owned();

    let saved_mode = {
        let mut settings = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        let mode = settings.permission_for_project(&root_str);
        settings.last_project_root = Some(root_str.clone());
        let _ = settings.save(&state.settings_path);
        mode
    };
    session.set_permission_mode(saved_mode);

    let terminal = session.terminal();
    let shell = terminal.shell().program.clone();
    let is_git = is_git_repo(&canonical_root);
    let checkpoints = CheckpointManager::new(session.path_guard());

    // Stream live ConPTY bytes and control-state changes to the frontend `xterm.js` terminal.
    let pty_pump_cancel = CancellationToken::new();
    spawn_pty_event_pumps(app, Arc::clone(&terminal), pty_pump_cancel.clone());

    let name = canonical_root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| root_str.clone());

    let control_state = AgentEvent::control_state_label(terminal.control_state());

    {
        let mut active = state.active_project.lock().await;
        *active = Some(ActiveProject {
            canonical_root,
            session: Arc::new(AsyncMutex::new(session)),
            terminal,
            checkpoints,
            pty_pump_cancel,
        });
    }

    Ok(ProjectInfo {
        root: root_str,
        name,
        is_git,
        shell,
        permission_mode: saved_mode,
        control_state,
    })
}

fn spawn_pty_event_pumps(
    app: AppHandle,
    terminal: Arc<openmi_platform::pty::PtyTerminal>,
    cancel: CancellationToken,
) {
    // 1. Raw PTY output bytes (base64 encoded for lossless ANSI / UTF-8 transport to xterm.js)
    let mut out_rx = terminal.subscribe_output();
    let app_out = app.clone();
    let cancel_out = cancel.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = cancel_out.cancelled() => break,
                chunk = out_rx.recv() => {
                    match chunk {
                        Ok(bytes) => {
                            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                            let _ = app_out.emit(EVENT_PTY_OUTPUT, encoded);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    // 2. Control state transitions (`AGENT_CONTROL` <-> `USER_CONTROL`)
    let mut ctrl_rx = terminal.subscribe_control();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                changed = ctrl_rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let current = *ctrl_rx.borrow();
                    let label = AgentEvent::control_state_label(current);
                    let _ = app.emit(EVENT_CONTROL_STATE, label);
                }
            }
        }
    });
}

#[tauri::command]
pub async fn new_chat(state: State<'_, DesktopState>) -> Result<(), String> {
    state.cancel_active_turn();
    let active = state.active_project.lock().await;
    if let Some(project) = active.as_ref() {
        let mut session = project.session.lock().await;
        session.clear_history();
    }
    Ok(())
}

#[tauri::command]
pub async fn fetch_models(
    supabase_url: String,
    supabase_anon_key: String,
    supabase_jwt: String,
) -> Result<Vec<AiModel>, String> {
    let client = SupabaseBackendClient::new(supabase_url, supabase_anon_key)
        .map_err(|e| e.to_string())?;
    Ok(client.fetch_models_with_fallback(&supabase_jwt).await)
}

#[tauri::command]
pub async fn fetch_credit_status(
    supabase_url: String,
    supabase_anon_key: String,
    supabase_jwt: String,
) -> Result<CreditStatus, String> {
    let client = SupabaseBackendClient::new(supabase_url, supabase_anon_key)
        .map_err(|e| e.to_string())?;
    client
        .fetch_credit_status(&supabase_jwt)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn send_turn(
    prompt: String,
    model: String,
    supabase_url: String,
    supabase_jwt: String,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<StartTurnResponse, String> {
    let (session_arc, checkpoints) = {
        let active = state.active_project.lock().await;
        let project = active
            .as_ref()
            .ok_or_else(|| "Open a project folder before sending a prompt.".to_string())?;
        (Arc::clone(&project.session), project.checkpoints.clone())
    };

    let proxy_url = format!("{}/functions/v1/ai-proxy", supabase_url.trim_end_matches('/'));
    let llm_client = Arc::new(
        ProxySseClient::new(proxy_url, supabase_jwt).map_err(|e| e.to_string())?,
    );

    let run_handle = checkpoints.begin_run(None);
    let run_id = run_handle.run_id();

    let cancel = CancellationToken::new();
    {
        let mut guard = state
            .active_turn_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.replace(cancel.clone()) {
            prev.cancel();
        }
    }

    let (ev_tx, mut ev_rx) = tokio::sync::mpsc::unbounded_channel::<AgentEvent>();
    let app_for_events = app.clone();
    tokio::spawn(async move {
        while let Some(ev) = ev_rx.recv().await {
            let _ = app_for_events.emit(EVENT_AGENT, ev);
        }
    });

    let run_id_bg = run_id.clone();
    let app_done = app.clone();
    tokio::spawn(async move {
        let mut session = session_arc.lock().await;
        session.set_model(model);
        session.set_llm(llm_client);
        session.set_before_write_hook(run_handle);

        match session.run_turn(&prompt, ev_tx.clone(), cancel).await {
            Ok(summary) => {
                let _ = app_done.emit(
                    EVENT_RUN_CHECKPOINT_READY,
                    RunCheckpointReadyPayload {
                        run_id: run_id_bg,
                        modified_count: summary.modified_files.len(),
                    },
                );
            }
            Err(err) => {
                let _ = ev_tx.send(AgentEvent::Error {
                    message: err.to_string(),
                });
            }
        }
    });

    Ok(StartTurnResponse { run_id })
}

#[tauri::command]
pub fn cancel_turn(state: State<'_, DesktopState>) -> Result<(), String> {
    state.cancel_active_turn();
    Ok(())
}

#[tauri::command]
pub fn resolve_approval(
    call_id: String,
    approved: bool,
    reason: Option<String>,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    let mut map = state
        .pending_approvals
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(tx) = map.remove(&call_id) {
        let decision = if approved {
            ApprovalDecision::Approve
        } else {
            ApprovalDecision::Deny { reason }
        };
        let _ = tx.send(decision);
        Ok(())
    } else {
        Err(format!("No pending approval found for `{call_id}`"))
    }
}

#[tauri::command]
pub async fn terminal_take_over(state: State<'_, DesktopState>) -> Result<String, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No active terminal.".to_string())?;
    let next = project.terminal.take_over();
    Ok(AgentEvent::control_state_label(next))
}

#[tauri::command]
pub async fn terminal_return_to_ai(state: State<'_, DesktopState>) -> Result<String, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No active terminal.".to_string())?;
    let captured = project.terminal.return_to_ai();
    Ok(captured)
}

#[tauri::command]
pub async fn terminal_write_input(
    data_base64: String,
    state: State<'_, DesktopState>,
) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("invalid base64 input: {e}"))?;
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No active terminal.".to_string())?;
    project
        .terminal
        .write_user_input(&bytes)
        .map_err(|e| e.to_string())?;
    let next: ControlState = project.terminal.control_state();
    Ok(AgentEvent::control_state_label(next))
}

#[tauri::command]
pub async fn terminal_resize(
    cols: u16,
    rows: u16,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    let active = state.active_project.lock().await;
    if let Some(project) = active.as_ref() {
        project
            .terminal
            .resize(cols.max(20), rows.max(5))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_checkpoint_runs(state: State<'_, DesktopState>) -> Result<Vec<RunSummary>, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No project open.".to_string())?;
    project.checkpoints.list_runs().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_run_diff(
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<RunDiff, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No project open.".to_string())?;
    project
        .checkpoints
        .diff_run(&run_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn undo_checkpoint_file(
    run_id: String,
    rel_path: String,
    state: State<'_, DesktopState>,
) -> Result<UndoResult, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No project open.".to_string())?;
    project
        .checkpoints
        .undo_file(&run_id, &rel_path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn undo_checkpoint_run(
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<Vec<UndoResult>, String> {
    let active = state.active_project.lock().await;
    let project = active
        .as_ref()
        .ok_or_else(|| "No project open.".to_string())?;
    project
        .checkpoints
        .undo_run(&run_id)
        .map_err(|e| e.to_string())
}
