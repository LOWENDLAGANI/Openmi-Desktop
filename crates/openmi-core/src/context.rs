//! Context builder constructing the system prompt and workspace summary for each session.

use crate::types::{Message, PermissionMode};
use ignore::WalkBuilder;
use openmi_platform::pty::ShellSpec;
use std::path::Path;

/// Maximum number of top-level / shallow entries included in the workspace snapshot.
const MAX_SUMMARY_FILES: usize = 80;
/// Maximum message history length before oldest non-system turns are trimmed.
const MAX_HISTORY_MESSAGES: usize = 120;

/// Builds grounded system prompts and trims conversation history to keep turns bounded.
pub struct ContextBuilder;

impl ContextBuilder {
    /// Builds the system message describing the local environment, project root,
    /// active shell, permission mode, and top-level workspace files.
    pub fn build_system_message(
        project_root: &Path,
        shell: &ShellSpec,
        mode: PermissionMode,
    ) -> Message {
        let tree_snapshot = build_workspace_snapshot(project_root, MAX_SUMMARY_FILES);
        let os_name = if cfg!(windows) {
            "Windows (x64)"
        } else if cfg!(target_os = "macos") {
            "macOS"
        } else {
            "Linux"
        };

        let mode_desc = match mode {
            PermissionMode::ReadOnly => "Read-only (inspect/search only; file writes and commands are blocked)",
            PermissionMode::Ask => "Ask (user approves file writes and commands)",
            PermissionMode::Trusted => "Trusted (local writes/commands run automatically; remote writes ask)",
            PermissionMode::FullAccess => "Full Access (all local tools and commands run immediately)",
        };

        let prompt = format!(
            "You are Openmi, a local-first agentic coding assistant.\n\
             All file operations are strictly confined to the project root and backed by automatic pre-run checkpoints.\n\n\
             Environment:\n\
             - OS: {os_name}\n\
             - Project root: {root}\n\
             - Active terminal shell: {shell_prog}\n\
             - Permission mode: {mode_desc}\n\n\
             Rules:\n\
             - Prefer `edit_file` (exact-once replacement) over rewriting whole files with `write_file`.\n\
             - Use `read_file`, `list_files`, and `search_files` to verify exact code before editing.\n\
             - All relative paths are resolved against the project root. Never attempt path traversal (`..`).\n\
             - Keep answers concise and directly grounded in tool observations.\n\n\
             Workspace snapshot (respecting .gitignore):\n\
             {tree_snapshot}",
            root = project_root.display(),
            shell_prog = shell.program,
        );

        Message::system(prompt)
    }

    /// Trims conversation history if it exceeds [`MAX_HISTORY_MESSAGES`], always preserving
    /// the leading system message and recent tool-call/result pairs.
    pub fn trim_history(messages: &mut Vec<Message>) {
        if messages.len() <= MAX_HISTORY_MESSAGES {
            return;
        }
        let has_system = messages
            .first()
            .map(|m| m.role == crate::types::Role::System)
            .unwrap_or(false);
        let keep_tail = MAX_HISTORY_MESSAGES.saturating_sub(if has_system { 1 } else { 0 });
        let split_at = messages.len().saturating_sub(keep_tail);
        if has_system {
            let system = messages[0].clone();
            let tail: Vec<Message> = messages.drain(split_at..).collect();
            messages.clear();
            messages.push(system);
            messages.extend(tail);
        } else {
            let tail: Vec<Message> = messages.drain(split_at..).collect();
            *messages = tail;
        }
    }
}

fn build_workspace_snapshot(project_root: &Path, limit: usize) -> String {
    let mut lines = Vec::new();
    let walker = WalkBuilder::new(project_root)
        .max_depth(Some(3))
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build();

    for entry in walker.flatten() {
        if entry.depth() == 0 {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(project_root) {
            let suffix = if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                "/"
            } else {
                ""
            };
            lines.push(format!("- {}{suffix}", rel.to_string_lossy().replace('\\', "/")));
            if lines.len() >= limit {
                lines.push(format!("- ... (truncated at {limit} entries)"));
                break;
            }
        }
    }

    if lines.is_empty() {
        "(empty workspace)".to_string()
    } else {
        lines.join("\n")
    }
}
