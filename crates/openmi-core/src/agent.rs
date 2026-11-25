//! Core agent loop with permission enforcement, loop caps (70 steps / 30 min wall clock),
//! mid-run takeover pause/resume, and event streaming.

use crate::context::ContextBuilder;
use crate::sse::{ChatRequest, LlmClient};
use crate::tools::{ToolContext, ToolRegistry};
use crate::types::{
    AgentError, AgentEvent, ApprovalDecision, ApprovalHandler, ApprovalRequest, BeforeWriteHook,
    LoopLimits, Message, PermissionMode, ToolRisk, TurnStopReason, TurnSummary,
};
use openmi_platform::paths::PathGuard;
use openmi_platform::pty::{BackgroundProcessManager, ControlState, PtyTerminal};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

/// Configuration for an [`AgentSession`].
#[derive(Debug, Clone)]
pub struct AgentConfig {
    pub model: String,
    pub permission_mode: PermissionMode,
    pub limits: LoopLimits,
}

impl AgentConfig {
    pub fn new(model: impl Into<String>, permission_mode: PermissionMode) -> Self {
        Self {
            model: model.into(),
            permission_mode,
            limits: LoopLimits::default(),
        }
    }
}

/// Stateful local agent session bound to one project root and one visible ConPTY terminal.
pub struct AgentSession {
    config: AgentConfig,
    path_guard: Arc<PathGuard>,
    terminal: Arc<PtyTerminal>,
    bg_processes: Arc<BackgroundProcessManager>,
    registry: ToolRegistry,
    llm: Arc<dyn LlmClient>,
    approval: Arc<dyn ApprovalHandler>,
    before_write_hook: Option<Arc<dyn BeforeWriteHook>>,
    messages: Vec<Message>,
}

impl AgentSession {
    /// Creates a new [`AgentSession`] anchored to `project_root`.
    pub fn new(
        project_root: impl AsRef<std::path::Path>,
        config: AgentConfig,
        llm: Arc<dyn LlmClient>,
        approval: Arc<dyn ApprovalHandler>,
    ) -> Result<Self, AgentError> {
        let path_guard = Arc::new(
            PathGuard::new(project_root.as_ref())
                .map_err(|e| AgentError::Platform(e.to_string()))?,
        );
        let terminal = Arc::new(
            PtyTerminal::spawn(path_guard.root(), 120, 36)
                .map_err(|e| AgentError::Platform(e.to_string()))?,
        );
        let bg_processes = Arc::new(BackgroundProcessManager::new(
            path_guard.root(),
            config.limits.max_background_processes,
        ));

        let system_msg = ContextBuilder::build_system_message(
            path_guard.root(),
            terminal.shell(),
            config.permission_mode,
        );

        Ok(Self {
            config,
            path_guard,
            terminal,
            bg_processes,
            registry: ToolRegistry::new(),
            llm,
            approval,
            before_write_hook: None,
            messages: vec![system_msg],
        })
    }

    /// Attaches an optional pre-write hook (used in Phase 3 for automatic checkpoints).
    pub fn set_before_write_hook(&mut self, hook: Arc<dyn BeforeWriteHook>) {
        self.before_write_hook = Some(hook);
    }

    /// Updates the active permission mode (and refreshes the system prompt).
    pub fn set_permission_mode(&mut self, mode: PermissionMode) {
        self.config.permission_mode = mode;
        if let Some(first) = self.messages.first_mut() {
            *first = ContextBuilder::build_system_message(
                self.path_guard.root(),
                self.terminal.shell(),
                mode,
            );
        }
    }

    /// Updates the active model identifier.
    pub fn set_model(&mut self, model: impl Into<String>) {
        self.config.model = model.into();
    }

    /// Replaces the LLM client (e.g., to attach a refreshed Supabase JWT before a turn).
    pub fn set_llm(&mut self, llm: Arc<dyn LlmClient>) {
        self.llm = llm;
    }

    /// Resets conversation history back to the fresh system prompt while keeping the ConPTY alive.
    pub fn clear_history(&mut self) {
        let sys = ContextBuilder::build_system_message(
            self.path_guard.root(),
            self.terminal.shell(),
            self.config.permission_mode,
        );
        self.messages = vec![sys];
    }

    /// Returns a shared handle to the live ConPTY terminal (for UI `xterm.js` streaming & Take Over).
    pub fn terminal(&self) -> Arc<PtyTerminal> {
        Arc::clone(&self.terminal)
    }

    /// Returns a shared handle to the project's [`PathGuard`].
    pub fn path_guard(&self) -> Arc<PathGuard> {
        Arc::clone(&self.path_guard)
    }

    /// Returns current conversation history.
    pub fn messages(&self) -> &[Message] {
        &self.messages
    }

    /// Runs a single user turn through the agent loop until completion, cancellation,
    /// step cap (70), or active wall-clock cap (30 min).
    pub async fn run_turn(
        &mut self,
        user_prompt: &str,
        events: UnboundedSender<AgentEvent>,
        cancel: CancellationToken,
    ) -> Result<TurnSummary, AgentError> {
        self.messages.push(Message::user(user_prompt));
        ContextBuilder::trim_history(&mut self.messages);

        let mut modified_files: Vec<PathBuf> = Vec::new();
        let mut active_elapsed = Duration::ZERO;
        let mut steps = 0usize;
        let mut final_text = String::new();

        for step in 1..=self.config.limits.max_steps {
            // Pause loop and wall-clock timer whenever the user has taken over the terminal.
            if self.wait_for_agent_control(&events, &cancel).await.is_err() {
                return Ok(TurnSummary {
                    steps,
                    final_text,
                    modified_files,
                    stop_reason: TurnStopReason::Cancelled,
                });
            }

            // Inject any manual terminal session transcript captured while user had control.
            if let Some(takeover_note) = self.terminal.drain_takeover_notes() {
                self.messages.push(Message::user(format!(
                    "[Manual user terminal session output returned to AI]\n{takeover_note}"
                )));
            }

            if cancel.is_cancelled() {
                return Ok(TurnSummary {
                    steps,
                    final_text,
                    modified_files,
                    stop_reason: TurnStopReason::Cancelled,
                });
            }

            if active_elapsed >= self.config.limits.max_wall_clock {
                let msg = format!(
                    "Stopped: active wall-clock limit ({:?}) reached.",
                    self.config.limits.max_wall_clock
                );
                let _ = events.send(AgentEvent::Error {
                    message: msg.clone(),
                });
                return Ok(TurnSummary {
                    steps,
                    final_text: msg,
                    modified_files,
                    stop_reason: TurnStopReason::WallClockLimitReached,
                });
            }

            steps = step;
            let _ = events.send(AgentEvent::StepStarted { step });
            let step_start = Instant::now();

            let request = ChatRequest {
                model: self.config.model.clone(),
                messages: self.messages.clone(),
                tools: self.registry.definitions(),
                stream: true,
            };

            let events_for_delta = events.clone();
            let response = match self
                .llm
                .stream_completion(
                    request,
                    &move |delta| {
                        let _ = events_for_delta.send(AgentEvent::TextDelta { delta });
                    },
                    cancel.clone(),
                )
                .await
            {
                Ok(r) => r,
                Err(crate::sse::LlmError::Cancelled) => {
                    return Ok(TurnSummary {
                        steps,
                        final_text,
                        modified_files,
                        stop_reason: TurnStopReason::Cancelled,
                    });
                }
                Err(err) => {
                    let _ = events.send(AgentEvent::Error {
                        message: err.to_string(),
                    });
                    return Err(AgentError::Llm(err));
                }
            };

            active_elapsed += step_start.elapsed();

            let assistant_content = if response.content.is_empty() {
                None
            } else {
                Some(response.content.clone())
            };
            let assistant_calls = if response.tool_calls.is_empty() {
                None
            } else {
                Some(response.tool_calls.clone())
            };
            self.messages
                .push(Message::assistant(assistant_content, assistant_calls));

            if response.tool_calls.is_empty() {
                final_text = response.content;
                let _ = events.send(AgentEvent::TurnCompleted {
                    steps,
                    final_text: final_text.clone(),
                    modified_files: modified_files
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect(),
                });
                return Ok(TurnSummary {
                    steps,
                    final_text,
                    modified_files,
                    stop_reason: TurnStopReason::Completed,
                });
            }

            // Execute each requested tool call in sequence.
            for tc in &response.tool_calls {
                if self.wait_for_agent_control(&events, &cancel).await.is_err() {
                    return Ok(TurnSummary {
                        steps,
                        final_text,
                        modified_files,
                        stop_reason: TurnStopReason::Cancelled,
                    });
                }

                let tool_name = tc.function.name.as_str();
                let parsed_args: Value = match serde_json::from_str(&tc.function.arguments) {
                    Ok(v) => v,
                    Err(e) => {
                        let err_msg = format!("invalid JSON arguments for `{tool_name}`: {e}");
                        self.messages
                            .push(Message::tool_result(&tc.id, tool_name, err_msg));
                        continue;
                    }
                };

                let risk = self.registry.classify_risk(tool_name, &parsed_args);
                let _ = events.send(AgentEvent::ToolCallRequested {
                    call_id: tc.id.clone(),
                    tool_name: tool_name.to_string(),
                    risk,
                    arguments: parsed_args.clone(),
                });

                // Enforce PermissionMode policy.
                if let Some(denial_msg) = self
                    .check_permission(&tc.id, tool_name, risk, &parsed_args, &events)
                    .await
                {
                    let _ = events.send(AgentEvent::ToolCompleted {
                        call_id: tc.id.clone(),
                        tool_name: tool_name.to_string(),
                        is_error: true,
                        output_preview: denial_msg.clone(),
                        modified_path: None,
                    });
                    self.messages
                        .push(Message::tool_result(&tc.id, tool_name, denial_msg));
                    continue;
                }

                let _ = events.send(AgentEvent::ToolStarted {
                    call_id: tc.id.clone(),
                    tool_name: tool_name.to_string(),
                });

                let tool_ctx = ToolContext {
                    path_guard: Arc::clone(&self.path_guard),
                    terminal: Arc::clone(&self.terminal),
                    bg_processes: Arc::clone(&self.bg_processes),
                    limits: self.config.limits,
                    cancel: cancel.clone(),
                    before_write_hook: self.before_write_hook.clone(),
                };

                let tool_start = Instant::now();
                let tool_result = match self.registry.execute(tool_name, parsed_args, &tool_ctx).await
                {
                    Ok(out) => out,
                    Err(err) => crate::tools::ToolOutput::err(err.to_string()),
                };

                // Only count tool execution time toward wall-clock if not paused in UserControl.
                if self.terminal.control_state() == ControlState::AgentControl {
                    active_elapsed += tool_start.elapsed();
                }

                let modified_str = tool_result.modified_path.as_ref().map(|p| {
                    if !modified_files.contains(p) {
                        modified_files.push(p.clone());
                    }
                    p.to_string_lossy().into_owned()
                });

                let preview = if tool_result.content.len() > 240 {
                    let mut end = 240;
                    while end > 0 && !tool_result.content.is_char_boundary(end) {
                        end -= 1;
                    }
                    format!("{}...", &tool_result.content[..end])
                } else {
                    tool_result.content.clone()
                };

                let _ = events.send(AgentEvent::ToolCompleted {
                    call_id: tc.id.clone(),
                    tool_name: tool_name.to_string(),
                    is_error: tool_result.is_error,
                    output_preview: preview,
                    modified_path: modified_str,
                });

                self.messages.push(Message::tool_result(
                    &tc.id,
                    tool_name,
                    tool_result.content,
                ));
            }

            ContextBuilder::trim_history(&mut self.messages);
        }

        let msg = format!(
            "Stopped: reached maximum step cap ({} steps/turn).",
            self.config.limits.max_steps
        );
        let _ = events.send(AgentEvent::Error {
            message: msg.clone(),
        });
        Ok(TurnSummary {
            steps,
            final_text: msg,
            modified_files,
            stop_reason: TurnStopReason::MaxStepsReached,
        })
    }

    async fn check_permission(
        &self,
        call_id: &str,
        tool_name: &str,
        risk: ToolRisk,
        args: &Value,
        events: &UnboundedSender<AgentEvent>,
    ) -> Option<String> {
        let needs_prompt = match (self.config.permission_mode, risk) {
            (_, ToolRisk::ReadOnly) => false,
            (PermissionMode::ReadOnly, _) => {
                return Some(format!(
                    "Blocked by Read-only permission mode: `{tool_name}` requires write or command permissions."
                ));
            }
            (PermissionMode::Ask, _) => true,
            (PermissionMode::Trusted, ToolRisk::LocalWrite | ToolRisk::LocalCommand) => false,
            (PermissionMode::Trusted, ToolRisk::RemoteWrite) => true,
            (PermissionMode::FullAccess, _) => false,
        };

        if !needs_prompt {
            return None;
        }

        let req = ApprovalRequest {
            call_id: call_id.to_string(),
            tool_name: tool_name.to_string(),
            risk,
            arguments: args.clone(),
            summary: self.registry.summarize_call(tool_name, args),
        };
        let _ = events.send(AgentEvent::ApprovalRequired {
            request: req.clone(),
        });

        match self.approval.request_approval(req).await {
            ApprovalDecision::Approve => None,
            ApprovalDecision::Deny { reason } => Some(
                reason.unwrap_or_else(|| format!("User denied execution of `{tool_name}`.")),
            ),
        }
    }

    async fn wait_for_agent_control(
        &self,
        events: &UnboundedSender<AgentEvent>,
        cancel: &CancellationToken,
    ) -> Result<(), ()> {
        if self.terminal.control_state() == ControlState::AgentControl {
            return Ok(());
        }
        let _ = events.send(AgentEvent::ControlStateChanged {
            state: AgentEvent::control_state_label(ControlState::UserControl),
        });
        let mut rx = self.terminal.subscribe_control();
        while self.terminal.control_state() == ControlState::UserControl {
            tokio::select! {
                _ = cancel.cancelled() => return Err(()),
                changed = rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                }
            }
        }
        let _ = events.send(AgentEvent::ControlStateChanged {
            state: AgentEvent::control_state_label(ControlState::AgentControl),
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sse::LlmError;
    use crate::types::{AutoApproveHandler, AutoDenyHandler, ToolCall, TurnResponse};
    use async_trait::async_trait;
    use serde_json::json;
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tempfile::TempDir;

    struct ScriptedLlm {
        turns: Mutex<VecDeque<TurnResponse>>,
    }

    impl ScriptedLlm {
        fn new(responses: Vec<TurnResponse>) -> Self {
            Self {
                turns: Mutex::new(responses.into()),
            }
        }
    }

    #[async_trait]
    impl LlmClient for ScriptedLlm {
        async fn stream_completion(
            &self,
            _request: ChatRequest,
            on_text_delta: &(dyn Fn(String) + Send + Sync),
            _cancel: CancellationToken,
        ) -> Result<TurnResponse, LlmError> {
            let next = self
                .turns
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| TurnResponse {
                    content: "done".to_string(),
                    tool_calls: Vec::new(),
                    finish_reason: Some("stop".to_string()),
                });
            if !next.content.is_empty() {
                on_text_delta(next.content.clone());
            }
            Ok(next)
        }
    }

    #[tokio::test]
    async fn read_only_mode_blocks_writes_and_allows_reads() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "hi\n").unwrap();

        let llm = Arc::new(ScriptedLlm::new(vec![
            TurnResponse {
                content: String::new(),
                tool_calls: vec![
                    ToolCall::new("c1", "read_file", json!({ "path": "hello.txt" }).to_string()),
                    ToolCall::new(
                        "c2",
                        "write_file",
                        json!({ "path": "pwn.txt", "content": "nope" }).to_string(),
                    ),
                ],
                finish_reason: Some("tool_calls".to_string()),
            },
            TurnResponse {
                content: "Finished inspection.".to_string(),
                tool_calls: Vec::new(),
                finish_reason: Some("stop".to_string()),
            },
        ]));

        let mut session = AgentSession::new(
            dir.path(),
            AgentConfig::new("deepseek-chat", PermissionMode::ReadOnly),
            llm,
            Arc::new(AutoApproveHandler),
        )
        .unwrap();

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let summary = session
            .run_turn("inspect", tx, CancellationToken::new())
            .await
            .unwrap();

        assert_eq!(summary.stop_reason, TurnStopReason::Completed);
        assert_eq!(summary.steps, 2);
        assert!(summary.modified_files.is_empty());
        assert!(!dir.path().join("pwn.txt").exists());

        let mut saw_write_blocked = false;
        while let Ok(ev) = rx.try_recv() {
            if let AgentEvent::ToolCompleted {
                tool_name,
                is_error,
                output_preview,
                ..
            } = ev
            {
                if tool_name == "write_file" && is_error && output_preview.contains("Read-only") {
                    saw_write_blocked = true;
                }
            }
        }
        assert!(saw_write_blocked);
    }

    #[tokio::test]
    async fn trusted_mode_runs_local_writes_and_asks_on_remote_writes() {
        let dir = TempDir::new().unwrap();

        let llm = Arc::new(ScriptedLlm::new(vec![
            TurnResponse {
                content: String::new(),
                tool_calls: vec![
                    ToolCall::new(
                        "c1",
                        "write_file",
                        json!({ "path": "ok.txt", "content": "local write" }).to_string(),
                    ),
                    ToolCall::new(
                        "c2",
                        "run_command",
                        json!({ "command": "git push origin main" }).to_string(),
                    ),
                ],
                finish_reason: Some("tool_calls".to_string()),
            },
            TurnResponse {
                content: "Local edit applied; remote push was denied.".to_string(),
                tool_calls: Vec::new(),
                finish_reason: Some("stop".to_string()),
            },
        ]));

        // AutoDenyHandler denies any prompt -> local write should STILL run in Trusted mode,
        // while `git push` must trigger prompt and be denied.
        let mut session = AgentSession::new(
            dir.path(),
            AgentConfig::new("deepseek-chat", PermissionMode::Trusted),
            llm,
            Arc::new(AutoDenyHandler),
        )
        .unwrap();

        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let summary = session
            .run_turn("edit and push", tx, CancellationToken::new())
            .await
            .unwrap();

        assert_eq!(summary.stop_reason, TurnStopReason::Completed);
        assert_eq!(summary.modified_files.len(), 1);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("ok.txt")).unwrap(),
            "local write"
        );
    }

    #[tokio::test]
    async fn enforces_step_cap() {
        let dir = TempDir::new().unwrap();
        // Always emits a tool call so the loop hits max_steps.
        let infinite_turns: Vec<TurnResponse> = (0..5)
            .map(|i| TurnResponse {
                content: String::new(),
                tool_calls: vec![ToolCall::new(
                    format!("c{i}"),
                    "list_files",
                    "{}".to_string(),
                )],
                finish_reason: Some("tool_calls".to_string()),
            })
            .collect();

        let mut cfg = AgentConfig::new("deepseek-chat", PermissionMode::FullAccess);
        cfg.limits.max_steps = 3;

        let mut session = AgentSession::new(
            dir.path(),
            cfg,
            Arc::new(ScriptedLlm::new(infinite_turns)),
            Arc::new(AutoApproveHandler),
        )
        .unwrap();

        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let summary = session
            .run_turn("loop", tx, CancellationToken::new())
            .await
            .unwrap();

        assert_eq!(summary.stop_reason, TurnStopReason::MaxStepsReached);
        assert_eq!(summary.steps, 3);
    }
}
