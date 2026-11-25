//! Core domain types, permission modes, loop caps, chat protocol, and agent events.

use async_trait::async_trait;
use openmi_platform::fs_atomic::{DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_READ_LINES};
use openmi_platform::pty::{ControlState, MAX_BACKGROUND_PROCESSES, MAX_COMMAND_OUTPUT_BYTES};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;
use thiserror::Error;

/// Permission modes controlling tool execution approval (saved per project).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    /// Inspect and search only; all writes and commands are blocked.
    ReadOnly,
    /// Default: prompt before file writes and commands.
    #[default]
    Ask,
    /// Routine local writes/commands run automatically; remote writes (e.g. `git push`, publish) still ask.
    Trusted,
    /// Everything runs immediately with zero prompts (still visible in ConPTY with Take Over/Stop & Undo).
    FullAccess,
}

/// Risk classification for a tool invocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolRisk {
    /// Pure inspection (`read_file`, `list_files`, `search_files`, `git_status`, `git_diff`, `git_log`, `read_process`).
    ReadOnly,
    /// Modifies local project files (`write_file`, `edit_file`, `delete_file`).
    LocalWrite,
    /// Executes local commands or manages local processes (`run_command`, `start_process`, `kill_process`).
    LocalCommand,
    /// Commands that mutate external/remote state (`git push`, `npm publish`, `cargo publish`, etc.).
    RemoteWrite,
}

/// Hard loop caps enforced by the agent runtime (from the locked specification).
#[derive(Debug, Clone, Copy)]
pub struct LoopLimits {
    /// Maximum agent reasoning/tool steps per user turn (default: 70).
    pub max_steps: usize,
    /// Maximum active wall-clock duration per turn (default: 30 minutes; paused during UserControl).
    pub max_wall_clock: Duration,
    /// Maximum bytes retained from command stdout/stderr tail (default: 32 KB).
    pub max_command_output_bytes: usize,
    /// Maximum concurrent background processes (default: 4).
    pub max_background_processes: usize,
    /// Maximum bytes read by `read_file` (default: 200 KB).
    pub max_read_bytes: usize,
    /// Maximum lines returned by `read_file` (default: 2,000).
    pub max_read_lines: usize,
    /// Per-command execution timeout (default: 120 seconds; paused during UserControl).
    pub command_timeout: Duration,
}

impl Default for LoopLimits {
    fn default() -> Self {
        Self {
            max_steps: 70,
            max_wall_clock: Duration::from_secs(30 * 60),
            max_command_output_bytes: MAX_COMMAND_OUTPUT_BYTES,
            max_background_processes: MAX_BACKGROUND_PROCESSES,
            max_read_bytes: DEFAULT_MAX_READ_BYTES,
            max_read_lines: DEFAULT_MAX_READ_LINES,
            command_timeout: Duration::from_secs(120),
        }
    }
}

/// OpenAI-compatible message roles used with the Openmi streaming proxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    User,
    Assistant,
    Tool,
}

/// Function call payload inside an assistant tool call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolFunctionCall {
    pub name: String,
    /// JSON-encoded arguments string (OpenAI wire format).
    pub arguments: String,
}

/// Single tool invocation emitted by the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub call_type: String,
    pub function: ToolFunctionCall,
}

impl ToolCall {
    pub fn new(id: impl Into<String>, name: impl Into<String>, arguments: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            call_type: "function".to_string(),
            function: ToolFunctionCall {
                name: name.into(),
                arguments: arguments.into(),
            },
        }
    }
}

/// Single chat message in the conversation history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub role: Role,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl Message {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: Role::System,
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: Role::User,
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn assistant(content: Option<String>, tool_calls: Option<Vec<ToolCall>>) -> Self {
        Self {
            role: Role::Assistant,
            content,
            tool_calls,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn tool_result(
        tool_call_id: impl Into<String>,
        name: impl Into<String>,
        content: impl Into<String>,
    ) -> Self {
        Self {
            role: Role::Tool,
            content: Some(content.into()),
            tool_calls: None,
            tool_call_id: Some(tool_call_id.into()),
            name: Some(name.into()),
        }
    }
}

/// Tool schema definition sent to the LLM proxy.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    #[serde(rename = "type")]
    pub tool_type: String,
    pub function: ToolFunctionSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolFunctionSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

impl ToolDefinition {
    pub fn function(
        name: impl Into<String>,
        description: impl Into<String>,
        parameters: Value,
    ) -> Self {
        Self {
            tool_type: "function".to_string(),
            function: ToolFunctionSpec {
                name: name.into(),
                description: description.into(),
                parameters,
            },
        }
    }
}

/// Assembled assistant response from a single LLM streaming request.
#[derive(Debug, Clone, Default)]
pub struct TurnResponse {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
    pub finish_reason: Option<String>,
}

/// Request sent to an [`ApprovalHandler`] when a tool requires user confirmation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub call_id: String,
    pub tool_name: String,
    pub risk: ToolRisk,
    pub arguments: Value,
    pub summary: String,
}

/// Decision returned by an [`ApprovalHandler`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approve,
    Deny { reason: Option<String> },
}

/// Hook for interactive UI or CLI approval prompts in `Ask` and `Trusted` modes.
#[async_trait]
pub trait ApprovalHandler: Send + Sync {
    async fn request_approval(&self, req: ApprovalRequest) -> ApprovalDecision;
}

/// Default approval handler that approves all requests (used for headless tests / FullAccess).
pub struct AutoApproveHandler;

#[async_trait]
impl ApprovalHandler for AutoApproveHandler {
    async fn request_approval(&self, _req: ApprovalRequest) -> ApprovalDecision {
        ApprovalDecision::Approve
    }
}

/// Approval handler that denies all interactive prompts (useful for non-interactive safety checks).
pub struct AutoDenyHandler;

#[async_trait]
impl ApprovalHandler for AutoDenyHandler {
    async fn request_approval(&self, req: ApprovalRequest) -> ApprovalDecision {
        ApprovalDecision::Deny {
            reason: Some(format!("approval denied for `{}`", req.tool_name)),
        }
    }
}

/// Optional hook invoked right before a file on disk is modified or deleted.
///
/// Phase 3 (`openmi-checkpoints`) hooks into this callback to record exact pre-run file snapshots.
pub trait BeforeWriteHook: Send + Sync {
    fn on_before_write(&self, canonical_path: &PathBuf);
}

/// Events emitted live by the agent loop for UI rendering and CLI output.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    StepStarted {
        step: usize,
    },
    TextDelta {
        delta: String,
    },
    ToolCallRequested {
        call_id: String,
        tool_name: String,
        risk: ToolRisk,
        arguments: Value,
    },
    ApprovalRequired {
        request: ApprovalRequest,
    },
    ToolStarted {
        call_id: String,
        tool_name: String,
    },
    ToolCompleted {
        call_id: String,
        tool_name: String,
        is_error: bool,
        output_preview: String,
        modified_path: Option<String>,
    },
    ControlStateChanged {
        state: String,
    },
    TurnCompleted {
        steps: usize,
        final_text: String,
        modified_files: Vec<String>,
    },
    Error {
        message: String,
    },
}

impl AgentEvent {
    pub fn control_state_label(state: ControlState) -> String {
        match state {
            ControlState::AgentControl => "AGENT_CONTROL".to_string(),
            ControlState::UserControl => "USER_CONTROL".to_string(),
        }
    }
}

/// Summary returned when [`crate::agent::AgentSession::run_turn`] completes.
#[derive(Debug, Clone)]
pub struct TurnSummary {
    pub steps: usize,
    pub final_text: String,
    pub modified_files: Vec<PathBuf>,
    pub stop_reason: TurnStopReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnStopReason {
    Completed,
    MaxStepsReached,
    WallClockLimitReached,
    Cancelled,
}

/// Top-level error type for `openmi-core`.
#[derive(Debug, Error)]
pub enum AgentError {
    #[error("LLM proxy error: {0}")]
    Llm(#[from] crate::sse::LlmError),

    #[error("platform error: {0}")]
    Platform(String),

    #[error("turn cancelled")]
    Cancelled,
}
