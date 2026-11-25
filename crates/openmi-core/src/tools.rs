//! Tool registry and all 13 built-in Openmi agent tools.
//!
//! Tools:
//! 1. `read_file` (200 KB / 2,000 lines cap)
//! 2. `write_file` (atomic write, BOM/CRLF-preserving if existing)
//! 3. `edit_file` (exact-once replacement, BOM/CRLF-preserving)
//! 4. `delete_file`
//! 5. `list_files` (`.gitignore`-aware)
//! 6. `search_files` (`grep-searcher` + `grep-regex`, `.gitignore`-aware)
//! 7. `run_command` (in visible ConPTY with 32 KB rolling tail & takeover awareness)
//! 8. `start_process` (bounded to 4 concurrent background processes, Job Object bound)
//! 9. `read_process`
//! 10. `kill_process`
//! 11. `git_status` (local read-only)
//! 12. `git_diff` (local read-only)
//! 13. `git_log` (local read-only)

use crate::types::{BeforeWriteHook, LoopLimits, ToolDefinition, ToolRisk};
use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::Searcher;
use ignore::WalkBuilder;
use openmi_platform::fs_atomic::{
    atomic_write_text_preserving_format, atomic_write_text_with_format, decode_text, read_text_file,
};
use openmi_platform::paths::PathGuard;
use openmi_platform::pty::{BackgroundProcessManager, PtyTerminal};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use thiserror::Error;
use tokio_util::sync::CancellationToken;

/// Runtime context passed to every tool execution.
pub struct ToolContext {
    pub path_guard: Arc<PathGuard>,
    pub terminal: Arc<PtyTerminal>,
    pub bg_processes: Arc<BackgroundProcessManager>,
    pub limits: LoopLimits,
    pub cancel: CancellationToken,
    pub before_write_hook: Option<Arc<dyn BeforeWriteHook>>,
}

/// Result returned by executing a tool.
#[derive(Debug, Clone)]
pub struct ToolOutput {
    pub content: String,
    pub is_error: bool,
    /// Canonical path modified/deleted on disk, if applicable.
    pub modified_path: Option<PathBuf>,
}

impl ToolOutput {
    pub fn ok(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: false,
            modified_path: None,
        }
    }

    pub fn ok_modified(content: impl Into<String>, path: PathBuf) -> Self {
        Self {
            content: content.into(),
            is_error: false,
            modified_path: Some(path),
        }
    }

    pub fn err(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            is_error: true,
            modified_path: None,
        }
    }
}

#[derive(Debug, Error)]
pub enum ToolError {
    #[error("unknown tool `{0}`")]
    UnknownTool(String),

    #[error("invalid arguments for `{tool}`: {reason}")]
    InvalidArgs { tool: String, reason: String },
}

/// Registry exposing tool JSON schemas, risk classification, and execution dispatch.
#[derive(Debug, Default)]
pub struct ToolRegistry;

impl ToolRegistry {
    pub fn new() -> Self {
        Self
    }

    /// Returns OpenAI-compatible JSON schemas for all 13 built-in tools.
    pub fn definitions(&self) -> Vec<ToolDefinition> {
        vec![
            ToolDefinition::function(
                "read_file",
                "Read a UTF-8 or UTF-16 text file inside the project root (capped at 200 KB and 2,000 lines).",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative path to the file inside the project root." },
                        "start_line": { "type": "integer", "minimum": 1, "description": "Optional 1-indexed start line." },
                        "end_line": { "type": "integer", "minimum": 1, "description": "Optional 1-indexed inclusive end line." }
                    },
                    "required": ["path"]
                }),
            ),
            ToolDefinition::function(
                "write_file",
                "Create or overwrite a file inside the project root atomically (preserving existing BOM and CRLF/LF).",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative path to the file." },
                        "content": { "type": "string", "description": "Full text content to write." }
                    },
                    "required": ["path", "content"]
                }),
            ),
            ToolDefinition::function(
                "edit_file",
                "Perform an exact-once substring replacement in an existing file, preserving BOM and CRLF/LF.",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative path to the file." },
                        "old_text": { "type": "string", "description": "Exact existing text to replace (must occur exactly once)." },
                        "new_text": { "type": "string", "description": "Replacement text." }
                    },
                    "required": ["path", "old_text", "new_text"]
                }),
            ),
            ToolDefinition::function(
                "delete_file",
                "Delete a file inside the project root.",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative path to the file to delete." }
                    },
                    "required": ["path"]
                }),
            ),
            ToolDefinition::function(
                "list_files",
                "List files and directories inside the project root, respecting .gitignore.",
                json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Optional relative subdirectory (default: '.')." },
                        "max_depth": { "type": "integer", "minimum": 1, "description": "Optional max recursion depth (default: 5)." },
                        "max_entries": { "type": "integer", "minimum": 1, "description": "Optional max returned entries (default: 500)." }
                    }
                }),
            ),
            ToolDefinition::function(
                "search_files",
                "Search project files using regex (grep-searcher), respecting .gitignore.",
                json!({
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "Regex pattern to search for." },
                        "path": { "type": "string", "description": "Optional relative directory or file to scope the search." },
                        "case_insensitive": { "type": "boolean", "description": "Case-insensitive matching (default: false)." },
                        "max_matches": { "type": "integer", "minimum": 1, "description": "Max matches to return (default: 200)." }
                    },
                    "required": ["pattern"]
                }),
            ),
            ToolDefinition::function(
                "run_command",
                "Run a shell command in the visible ConPTY terminal locked to the project root (32 KB output tail).",
                json!({
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "Shell command to execute." }
                    },
                    "required": ["command"]
                }),
            ),
            ToolDefinition::function(
                "start_process",
                "Start a background process bound to a Job Object (max 4 concurrent processes).",
                json!({
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "Command to run in the background." }
                    },
                    "required": ["command"]
                }),
            ),
            ToolDefinition::function(
                "read_process",
                "Read the buffered stdout/stderr tail and status of a background process.",
                json!({
                    "type": "object",
                    "properties": {
                        "process_id": { "type": "string", "description": "Process ID returned by start_process." }
                    },
                    "required": ["process_id"]
                }),
            ),
            ToolDefinition::function(
                "kill_process",
                "Terminate a background process and all of its child processes.",
                json!({
                    "type": "object",
                    "properties": {
                        "process_id": { "type": "string", "description": "Process ID returned by start_process." }
                    },
                    "required": ["process_id"]
                }),
            ),
            ToolDefinition::function(
                "git_status",
                "Run read-only local `git status --porcelain=v1 -b` in the project root.",
                json!({
                    "type": "object",
                    "properties": {}
                }),
            ),
            ToolDefinition::function(
                "git_diff",
                "Run read-only local `git diff` in the project root.",
                json!({
                    "type": "object",
                    "properties": {
                        "staged": { "type": "boolean", "description": "Show staged diff (`--cached`)." },
                        "path": { "type": "string", "description": "Optional relative file path to diff." }
                    }
                }),
            ),
            ToolDefinition::function(
                "git_log",
                "Run read-only local `git log` in the project root.",
                json!({
                    "type": "object",
                    "properties": {
                        "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Number of commits to show (default: 20)." }
                    }
                }),
            ),
        ]
    }

    /// Classifies the safety risk of a tool call for `PermissionMode` enforcement.
    pub fn classify_risk(&self, name: &str, args: &Value) -> ToolRisk {
        match name {
            "read_file" | "list_files" | "search_files" | "read_process" | "git_status"
            | "git_diff" | "git_log" => ToolRisk::ReadOnly,
            "write_file" | "edit_file" | "delete_file" => ToolRisk::LocalWrite,
            "kill_process" => ToolRisk::LocalCommand,
            "run_command" | "start_process" => {
                let cmd = args
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if is_remote_write_command(cmd) {
                    ToolRisk::RemoteWrite
                } else {
                    ToolRisk::LocalCommand
                }
            }
            _ => ToolRisk::RemoteWrite,
        }
    }

    /// Human-readable one-line summary for approval dialogs.
    pub fn summarize_call(&self, name: &str, args: &Value) -> String {
        match name {
            "write_file" | "edit_file" | "delete_file" | "read_file" => {
                let p = args.get("path").and_then(Value::as_str).unwrap_or("?");
                format!("{name} `{p}`")
            }
            "run_command" | "start_process" => {
                let c = args.get("command").and_then(Value::as_str).unwrap_or("?");
                format!("{name}: `{c}`")
            }
            "kill_process" => {
                let id = args.get("process_id").and_then(Value::as_str).unwrap_or("?");
                format!("kill_process `{id}`")
            }
            _ => name.to_string(),
        }
    }

    /// Dispatches and executes a tool call.
    pub async fn execute(
        &self,
        name: &str,
        args: Value,
        ctx: &ToolContext,
    ) -> Result<ToolOutput, ToolError> {
        match name {
            "read_file" => exec_read_file(args, ctx),
            "write_file" => exec_write_file(args, ctx),
            "edit_file" => exec_edit_file(args, ctx),
            "delete_file" => exec_delete_file(args, ctx),
            "list_files" => exec_list_files(args, ctx),
            "search_files" => exec_search_files(args, ctx),
            "run_command" => exec_run_command(args, ctx).await,
            "start_process" => exec_start_process(args, ctx),
            "read_process" => exec_read_process(args, ctx),
            "kill_process" => exec_kill_process(args, ctx),
            "git_status" => exec_git_status(ctx),
            "git_diff" => exec_git_diff(args, ctx),
            "git_log" => exec_git_log(args, ctx),
            _ => Err(ToolError::UnknownTool(name.to_string())),
        }
    }
}

/// Detects commands that mutate remote repositories, registries, or cloud deployments
/// so `Trusted` mode still prompts before executing them.
pub fn is_remote_write_command(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();

    for window in tokens.windows(2) {
        match (window[0], window[1]) {
            ("git", "push")
            | ("npm", "publish")
            | ("pnpm", "publish")
            | ("yarn", "publish")
            | ("cargo", "publish")
            | ("poetry", "publish")
            | ("twine", "upload")
            | ("docker", "push")
            | ("podman", "push")
            | ("kubectl", "apply")
            | ("kubectl", "delete")
            | ("terraform", "apply")
            | ("terraform", "destroy")
            | ("gh", "release")
            | ("vercel", "deploy")
            | ("fly", "deploy")
            | ("supabase", "db") => return true,
            _ => {}
        }
    }

    // Also catch chained commands like `git add . && git push` or `git -C repo push`
    if lower.contains("git ") && (lower.contains(" push") || lower.contains(" push\t")) {
        return true;
    }

    false
}

fn require_str<'a>(args: &'a Value, tool: &str, field: &str) -> Result<&'a str, ToolError> {
    args.get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::InvalidArgs {
            tool: tool.to_string(),
            reason: format!("missing required string field `{field}`"),
        })
}

fn exec_read_file(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let rel_path = require_str(&args, "read_file", "path")?;
    let resolved = match ctx.path_guard.resolve_existing(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    if resolved.is_dir() {
        return Ok(ToolOutput::err(format!(
            "`{rel_path}` is a directory; use `list_files` instead"
        )));
    }

    let read = match read_text_file(&resolved, ctx.limits.max_read_bytes, ctx.limits.max_read_lines) {
        Ok(r) => r,
        Err(e) => return Ok(ToolOutput::err(format!("failed to read `{rel_path}`: {e}"))),
    };

    let start_line = args
        .get("start_line")
        .and_then(Value::as_u64)
        .map(|v| v.max(1) as usize)
        .unwrap_or(1);
    let end_line = args
        .get("end_line")
        .and_then(Value::as_u64)
        .map(|v| v.max(1) as usize);

    let all_lines: Vec<&str> = read.content.split('\n').collect();
    let start_idx = start_line.saturating_sub(1).min(all_lines.len());
    let end_idx = end_line
        .map(|e| e.min(all_lines.len()))
        .unwrap_or(all_lines.len())
        .max(start_idx);

    let mut out = String::new();
    for (idx, line) in all_lines[start_idx..end_idx].iter().enumerate() {
        let line_no = start_idx + idx + 1;
        out.push_str(&format!("{line_no:>4} | {line}\n"));
    }

    if read.truncated {
        out.push_str(&format!(
            "\n[truncated: file is {} bytes / {}+ lines; cap is {} bytes / {} lines]",
            read.total_bytes,
            read.total_lines,
            ctx.limits.max_read_bytes,
            ctx.limits.max_read_lines
        ));
    }

    Ok(ToolOutput::ok(out))
}

fn exec_write_file(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let rel_path = require_str(&args, "write_file", "path")?;
    let content = require_str(&args, "write_file", "content")?;

    let resolved = match ctx.path_guard.resolve_for_write(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    if resolved == ctx.path_guard.root() || resolved.is_dir() {
        return Ok(ToolOutput::err(format!(
            "cannot overwrite directory `{rel_path}`"
        )));
    }

    if let Some(hook) = &ctx.before_write_hook {
        hook.on_before_write(&resolved);
    }

    match atomic_write_text_preserving_format(&resolved, content) {
        Ok(fmt) => Ok(ToolOutput::ok_modified(
            format!(
                "wrote `{rel_path}` ({} bytes normalized, format: {:?}/{:?})",
                content.len(),
                fmt.encoding,
                fmt.line_ending
            ),
            resolved,
        )),
        Err(e) => Ok(ToolOutput::err(format!("failed to write `{rel_path}`: {e}"))),
    }
}

fn exec_edit_file(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let rel_path = require_str(&args, "edit_file", "path")?;
    let old_text = require_str(&args, "edit_file", "old_text")?;
    let new_text = require_str(&args, "edit_file", "new_text")?;

    if old_text.is_empty() {
        return Ok(ToolOutput::err("`old_text` must not be empty"));
    }

    let resolved = match ctx.path_guard.resolve_existing(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    let raw_bytes = match std::fs::read(&resolved) {
        Ok(b) => b,
        Err(e) => return Ok(ToolOutput::err(format!("failed to read `{rel_path}`: {e}"))),
    };

    let (normalized, format) = match decode_text(&raw_bytes, &resolved) {
        Ok(v) => v,
        Err(e) => return Ok(ToolOutput::err(format!("failed to decode `{rel_path}`: {e}"))),
    };

    let normalized_old = old_text.replace("\r\n", "\n");
    let normalized_new = new_text.replace("\r\n", "\n");

    let occurrences = normalized.matches(&normalized_old).count();
    if occurrences == 0 {
        return Ok(ToolOutput::err(format!(
            "exact-once edit failed for `{rel_path}`: `old_text` was not found"
        )));
    }
    if occurrences > 1 {
        return Ok(ToolOutput::err(format!(
            "exact-once edit failed for `{rel_path}`: `old_text` matched {occurrences} times (must match exactly once)"
        )));
    }

    if let Some(hook) = &ctx.before_write_hook {
        hook.on_before_write(&resolved);
    }

    let updated = normalized.replacen(&normalized_old, &normalized_new, 1);
    match atomic_write_text_with_format(&resolved, &updated, format) {
        Ok(()) => Ok(ToolOutput::ok_modified(
            format!(
                "edited `{rel_path}` (exact-once replacement preserved {:?}/{:?})",
                format.encoding, format.line_ending
            ),
            resolved,
        )),
        Err(e) => Ok(ToolOutput::err(format!("failed to save `{rel_path}`: {e}"))),
    }
}

fn exec_delete_file(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let rel_path = require_str(&args, "delete_file", "path")?;
    let resolved = match ctx.path_guard.resolve_existing(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    if resolved == ctx.path_guard.root() {
        return Ok(ToolOutput::err("refusing to delete the project root"));
    }
    if resolved.is_dir() {
        return Ok(ToolOutput::err(format!(
            "`{rel_path}` is a directory; `delete_file` only removes files"
        )));
    }

    if let Some(hook) = &ctx.before_write_hook {
        hook.on_before_write(&resolved);
    }

    match std::fs::remove_file(&resolved) {
        Ok(()) => Ok(ToolOutput::ok_modified(
            format!("deleted `{rel_path}`"),
            resolved,
        )),
        Err(e) => Ok(ToolOutput::err(format!("failed to delete `{rel_path}`: {e}"))),
    }
}

fn exec_list_files(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let rel_path = args.get("path").and_then(Value::as_str).unwrap_or(".");
    let max_depth = args
        .get("max_depth")
        .and_then(Value::as_u64)
        .map(|d| d as usize)
        .unwrap_or(5);
    let max_entries = args
        .get("max_entries")
        .and_then(Value::as_u64)
        .map(|m| m as usize)
        .unwrap_or(500);

    let target = match ctx.path_guard.resolve_existing(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    let mut items = Vec::new();
    let mut truncated = false;

    let walker = WalkBuilder::new(&target)
        .max_depth(Some(max_depth))
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();

    for entry in walker.flatten() {
        if entry.path() == target {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(ctx.path_guard.root())
            .unwrap_or(entry.path());
        let suffix = if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            "/"
        } else {
            ""
        };
        items.push(format!(
            "{}{suffix}",
            rel.to_string_lossy().replace('\\', "/")
        ));
        if items.len() >= max_entries {
            truncated = true;
            break;
        }
    }

    items.sort();
    let mut out = items.join("\n");
    if truncated {
        out.push_str(&format!("\n[truncated at {max_entries} entries]"));
    }
    if out.is_empty() {
        out = "(no files found)".to_string();
    }
    Ok(ToolOutput::ok(out))
}

fn exec_search_files(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let pattern = require_str(&args, "search_files", "pattern")?;
    let rel_path = args.get("path").and_then(Value::as_str).unwrap_or(".");
    let case_insensitive = args
        .get("case_insensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_matches = args
        .get("max_matches")
        .and_then(Value::as_u64)
        .map(|m| m as usize)
        .unwrap_or(200);

    let target = match ctx.path_guard.resolve_existing(rel_path) {
        Ok(p) => p,
        Err(e) => return Ok(ToolOutput::err(format!("PathGuard rejected `{rel_path}`: {e}"))),
    };

    let matcher = match RegexMatcherBuilder::new()
        .case_insensitive(case_insensitive)
        .build(pattern)
    {
        Ok(m) => m,
        Err(e) => return Ok(ToolOutput::err(format!("invalid regex `{pattern}`: {e}"))),
    };

    let mut searcher = Searcher::new();
    let mut results = Vec::new();
    let mut truncated = false;

    let walker = WalkBuilder::new(&target)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();

    'walk: for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let display_path = path
            .strip_prefix(ctx.path_guard.root())
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        let _ = searcher.search_path(
            &matcher,
            path,
            UTF8(|line_num, line| {
                if results.len() >= max_matches {
                    truncated = true;
                    return Ok(false);
                }
                results.push(format!("{display_path}:{line_num}: {}", line.trim_end()));
                Ok(true)
            }),
        );
        if truncated {
            break 'walk;
        }
    }

    if results.is_empty() {
        Ok(ToolOutput::ok("(no matches)"))
    } else {
        let mut out = results.join("\n");
        if truncated {
            out.push_str(&format!("\n[truncated at {max_matches} matches]"));
        }
        Ok(ToolOutput::ok(out))
    }
}

async fn exec_run_command(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let command = require_str(&args, "run_command", "command")?;

    match ctx
        .terminal
        .run_command(command, ctx.limits.command_timeout, ctx.cancel.clone())
        .await
    {
        Ok(res) => {
            let mut body = format!("exit_code: {}\n", res.exit_code);
            if res.truncated {
                body.push_str("[output truncated to 32 KB rolling tail]\n");
            }
            body.push_str(&res.output);
            if let Some(takeover) = res.user_takeover_transcript {
                body.push_str("\n\n[User Takeover Session Output]\n");
                body.push_str(&takeover);
            }
            Ok(ToolOutput {
                content: body,
                is_error: res.exit_code != 0,
                modified_path: None,
            })
        }
        Err(e) => Ok(ToolOutput::err(format!("run_command failed: {e}"))),
    }
}

fn exec_start_process(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let command = require_str(&args, "start_process", "command")?;
    match ctx.bg_processes.start(command) {
        Ok(id) => Ok(ToolOutput::ok(
            json!({ "process_id": id, "status": "running" }).to_string(),
        )),
        Err(e) => Ok(ToolOutput::err(format!("start_process failed: {e}"))),
    }
}

fn exec_read_process(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let id = require_str(&args, "read_process", "process_id")?;
    match ctx.bg_processes.read(id) {
        Ok(st) => Ok(ToolOutput::ok(
            json!({
                "process_id": st.id,
                "command": st.command,
                "running": st.running,
                "exit_code": st.exit_code,
                "truncated": st.truncated,
                "output": st.output,
            })
            .to_string(),
        )),
        Err(e) => Ok(ToolOutput::err(format!("read_process failed: {e}"))),
    }
}

fn exec_kill_process(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let id = require_str(&args, "kill_process", "process_id")?;
    match ctx.bg_processes.kill(id) {
        Ok(()) => Ok(ToolOutput::ok(format!("killed process `{id}`"))),
        Err(e) => Ok(ToolOutput::err(format!("kill_process failed: {e}"))),
    }
}

fn run_git_readonly(ctx: &ToolContext, git_args: &[&str]) -> ToolOutput {
    let output = Command::new("git")
        .args(git_args)
        .current_dir(ctx.path_guard.root())
        .output();

    match output {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            if out.status.success() {
                let text = if stdout.trim().is_empty() {
                    "(clean / no output)".to_string()
                } else {
                    truncate_utf8(&stdout, ctx.limits.max_command_output_bytes)
                };
                ToolOutput::ok(text)
            } else {
                ToolOutput::err(format!(
                    "git {} failed: {}",
                    git_args.join(" "),
                    stderr.trim()
                ))
            }
        }
        Err(e) => ToolOutput::err(format!("failed to invoke git: {e}")),
    }
}

fn exec_git_status(ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    Ok(run_git_readonly(ctx, &["status", "--porcelain=v1", "-b"]))
}

fn exec_git_diff(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let staged = args.get("staged").and_then(Value::as_bool).unwrap_or(false);
    let mut git_args: Vec<String> = vec!["diff".to_string()];
    if staged {
        git_args.push("--cached".to_string());
    }
    if let Some(rel_path) = args.get("path").and_then(Value::as_str) {
        if let Err(e) = ctx.path_guard.resolve_existing(rel_path) {
            return Ok(ToolOutput::err(format!(
                "PathGuard rejected git_diff path `{rel_path}`: {e}"
            )));
        }
        git_args.push("--".to_string());
        git_args.push(rel_path.to_string());
    }
    let refs: Vec<&str> = git_args.iter().map(String::as_str).collect();
    Ok(run_git_readonly(ctx, &refs))
}

fn exec_git_log(args: Value, ctx: &ToolContext) -> Result<ToolOutput, ToolError> {
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, 100);
    let n_arg = format!("-n{limit}");
    Ok(run_git_readonly(
        ctx,
        &["log", &n_arg, "--oneline", "--decorate"],
    ))
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n[truncated to {max_bytes} bytes]", &s[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmi_platform::fs_atomic::{atomic_write_text_with_format, LineEnding, TextEncoding, TextFormat};
    use tempfile::TempDir;

    fn make_ctx() -> (TempDir, ToolContext) {
        let dir = TempDir::new().unwrap();
        let guard = Arc::new(PathGuard::new(dir.path()).unwrap());
        let term = Arc::new(PtyTerminal::spawn(guard.root(), 100, 30).unwrap());
        let bg = Arc::new(BackgroundProcessManager::new(guard.root(), 4));
        let ctx = ToolContext {
            path_guard: guard,
            terminal: term,
            bg_processes: bg,
            limits: LoopLimits::default(),
            cancel: CancellationToken::new(),
            before_write_hook: None,
        };
        (dir, ctx)
    }

    #[tokio::test]
    async fn edit_file_enforces_exact_once_and_preserves_bom_crlf() {
        let (_dir, ctx) = make_ctx();
        let reg = ToolRegistry::new();
        let path = ctx.path_guard.root().join("sample.txt");

        let fmt = TextFormat {
            encoding: TextEncoding::Utf8Bom,
            line_ending: LineEnding::Crlf,
        };
        atomic_write_text_with_format(&path, "alpha\nbeta\nalpha\n", fmt).unwrap();

        // Duplicate match -> error
        let dup = reg
            .execute(
                "edit_file",
                json!({ "path": "sample.txt", "old_text": "alpha", "new_text": "omega" }),
                &ctx,
            )
            .await
            .unwrap();
        assert!(dup.is_error);
        assert!(dup.content.contains("matched 2 times"));

        // Missing match -> error
        let miss = reg
            .execute(
                "edit_file",
                json!({ "path": "sample.txt", "old_text": "missing", "new_text": "x" }),
                &ctx,
            )
            .await
            .unwrap();
        assert!(miss.is_error);

        // Exact-once match -> succeeds and preserves UTF-8 BOM + CRLF
        let ok = reg
            .execute(
                "edit_file",
                json!({ "path": "sample.txt", "old_text": "beta", "new_text": "BETA" }),
                &ctx,
            )
            .await
            .unwrap();
        assert!(!ok.is_error);

        let raw = std::fs::read(&path).unwrap();
        assert!(raw.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(&raw[3..], b"alpha\r\nBETA\r\nalpha\r\n");
    }

    #[tokio::test]
    async fn list_and_search_files_respect_gitignore() {
        let (dir, ctx) = make_ctx();
        let reg = ToolRegistry::new();

        // Initialize a `.git` dir so `ignore` crate activates `.gitignore` rules.
        std::fs::create_dir_all(dir.path().join(".git")).unwrap();
        std::fs::write(dir.path().join(".gitignore"), "ignored_dir/\n").unwrap();
        std::fs::create_dir_all(dir.path().join("ignored_dir")).unwrap();
        std::fs::write(dir.path().join("ignored_dir/secret.txt"), "needle_token").unwrap();
        std::fs::write(dir.path().join("visible.rs"), "let x = \"needle_token\";\n").unwrap();

        let listed = reg.execute("list_files", json!({}), &ctx).await.unwrap();
        assert!(!listed.is_error);
        assert!(listed.content.contains("visible.rs"));
        assert!(!listed.content.contains("ignored_dir/secret.txt"));

        let searched = reg
            .execute("search_files", json!({ "pattern": "needle_token" }), &ctx)
            .await
            .unwrap();
        assert!(!searched.is_error);
        assert!(searched.content.contains("visible.rs:1:"));
        assert!(!searched.content.contains("ignored_dir"));
    }

    #[test]
    fn classifies_remote_write_commands_for_trusted_mode() {
        let reg = ToolRegistry::new();
        assert_eq!(
            reg.classify_risk("run_command", &json!({ "command": "cargo test" })),
            ToolRisk::LocalCommand
        );
        assert_eq!(
            reg.classify_risk("run_command", &json!({ "command": "git push origin main" })),
            ToolRisk::RemoteWrite
        );
        assert_eq!(
            reg.classify_risk("run_command", &json!({ "command": "npm publish" })),
            ToolRisk::RemoteWrite
        );
        assert_eq!(
            reg.classify_risk("write_file", &json!({ "path": "a.rs", "content": "" })),
            ToolRisk::LocalWrite
        );
        assert_eq!(
            reg.classify_risk("git_status", &json!({})),
            ToolRisk::ReadOnly
        );
    }
}
