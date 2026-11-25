//! `openmi-cli`: Headless CLI harness to test `openmi-core` without a GUI.
//!
//! Subcommands:
//! - `smoke-test`: End-to-end offline verification of `openmi-platform` + `openmi-core`
//!   (SSE parser, Path Guard, BOM/CRLF atomic edits, ConPTY `run_command`, background processes,
//!   and agent loop).
//! - `run`: Execute a live headless turn against the Openmi managed Supabase proxy
//!   (authenticating with a Supabase JWT — zero BYOK).

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use clap::{Parser, Subcommand, ValueEnum};
use openmi_core::agent::{AgentConfig, AgentSession};
use openmi_core::sse::{ChatRequest, LlmClient, LlmError, ProxySseClient, SseStreamParser};
use openmi_core::types::{
    AgentEvent, ApprovalDecision, ApprovalHandler, ApprovalRequest, AutoApproveHandler,
    PermissionMode, TurnResponse, TurnStopReason,
};
use openmi_platform::fs_atomic::{
    atomic_write_text_with_format, LineEnding, TextEncoding, TextFormat,
};
use serde_json::json;
use std::collections::VecDeque;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

#[derive(Parser, Debug)]
#[command(
    name = "openmi-cli",
    version,
    about = "Headless CLI harness to test openmi-core without a UI"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Run a complete end-to-end offline smoke test of openmi-core and openmi-platform.
    SmokeTest,

    /// Run a headless agent turn against the Openmi managed proxy (requires Supabase JWT).
    Run {
        /// Project folder to lock the agent into.
        #[arg(long, default_value = ".")]
        project: PathBuf,

        /// Managed Openmi proxy URL (e.g. https://<ref>.supabase.co/functions/v1/ai-proxy).
        #[arg(long, env = "OPENMI_PROXY_URL")]
        proxy_url: String,

        /// Supabase user JWT bearer token (Zero BYOK: never pass provider API keys).
        #[arg(long, env = "OPENMI_SUPABASE_JWT")]
        token: String,

        /// Model ID from the Supabase `ai_models` catalog.
        #[arg(long, default_value = "deepseek-chat")]
        model: String,

        /// Permission mode for this run.
        #[arg(long, value_enum, default_value = "ask")]
        mode: CliPermissionMode,

        /// User prompt to send to the agent.
        #[arg(long)]
        prompt: String,
    },
}

#[derive(Copy, Clone, Debug, ValueEnum)]
enum CliPermissionMode {
    ReadOnly,
    Ask,
    Trusted,
    FullAccess,
}

impl From<CliPermissionMode> for PermissionMode {
    fn from(v: CliPermissionMode) -> Self {
        match v {
            CliPermissionMode::ReadOnly => PermissionMode::ReadOnly,
            CliPermissionMode::Ask => PermissionMode::Ask,
            CliPermissionMode::Trusted => PermissionMode::Trusted,
            CliPermissionMode::FullAccess => PermissionMode::FullAccess,
        }
    }
}

struct InteractiveCliApproval;

#[async_trait]
impl ApprovalHandler for InteractiveCliApproval {
    async fn request_approval(&self, req: ApprovalRequest) -> ApprovalDecision {
        eprint!(
            "\n[APPROVAL REQUIRED | {:?}] {} — approve? [y/N]: ",
            req.risk, req.summary
        );
        let _ = io::stderr().flush();
        let mut line = String::new();
        if io::stdin().read_line(&mut line).is_ok() {
            let trimmed = line.trim().to_ascii_lowercase();
            if trimmed == "y" || trimmed == "yes" {
                return ApprovalDecision::Approve;
            }
        }
        ApprovalDecision::Deny {
            reason: Some("denied by CLI user".to_string()),
        }
    }
}

/// Mock LLM client that feeds raw OpenAI-compatible SSE byte streams through [`SseStreamParser`]
/// so the smoke test exercises real SSE chunked decoding and tool-call stitching.
struct SseSmokeLlm {
    scripted_sse_payloads: Mutex<VecDeque<String>>,
}

impl SseSmokeLlm {
    fn new(payloads: Vec<String>) -> Self {
        Self {
            scripted_sse_payloads: Mutex::new(payloads.into()),
        }
    }
}

#[async_trait]
impl LlmClient for SseSmokeLlm {
    async fn stream_completion(
        &self,
        _request: ChatRequest,
        on_text_delta: &(dyn Fn(String) + Send + Sync),
        _cancel: CancellationToken,
    ) -> Result<TurnResponse, LlmError> {
        let raw_sse = self
            .scripted_sse_payloads
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| {
                "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
                    .to_string()
            });

        let mut parser = SseStreamParser::new();
        for chunk in raw_sse.as_bytes().chunks(23) {
            for delta in parser.push_bytes(chunk)? {
                on_text_delta(delta);
            }
        }
        Ok(parser.finish())
    }
}

fn sse_tool_step(calls: Vec<(&str, &str, serde_json::Value)>) -> String {
    let mut out = String::new();
    for (idx, (id, name, args)) in calls.into_iter().enumerate() {
        let args_str = args.to_string();
        let mid = args_str.len() / 2;
        let part1 = &args_str[..mid];
        let part2 = &args_str[mid..];

        let frame1 = json!({
            "choices": [{
                "delta": {
                    "tool_calls": [{
                        "index": idx,
                        "id": id,
                        "function": { "name": name, "arguments": part1 }
                    }]
                }
            }]
        });
        let frame2 = json!({
            "choices": [{
                "delta": {
                    "tool_calls": [{
                        "index": idx,
                        "function": { "arguments": part2 }
                    }]
                }
            }]
        });
        out.push_str(&format!("data: {frame1}\n\ndata: {frame2}\n\n"));
    }
    out.push_str("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n");
    out
}

fn sse_final_text(text: &str) -> String {
    let frame = json!({
        "choices": [{
            "delta": { "content": text },
            "finish_reason": "stop"
        }]
    });
    format!("data: {frame}\n\ndata: [DONE]\n\n")
}

async fn run_smoke_test() -> Result<()> {
    println!("=== Openmi Phase 1 Headless Smoke Test ===");

    let temp = TempDir::new().context("create temp workspace")?;
    let root = temp.path();

    // Seed a UTF-8 BOM + CRLF file to prove format preservation end-to-end.
    let win_file = root.join("src").join("app.rs");
    let win_fmt = TextFormat {
        encoding: TextEncoding::Utf8Bom,
        line_ending: LineEnding::Crlf,
    };
    atomic_write_text_with_format(
        &win_file,
        "pub fn greet() -> &'static str {\n    \"hello old\"\n}\n",
        win_fmt,
    )?;

    let llm = Arc::new(SseSmokeLlm::new(vec![
        // Step 1: Inspect workspace + test PathGuard rejection on adversarial path
        sse_tool_step(vec![
            ("tc_1", "list_files", json!({})),
            ("tc_2", "search_files", json!({ "pattern": "hello old" })),
            ("tc_3", "read_file", json!({ "path": "src/app.rs" })),
            ("tc_4", "read_file", json!({ "path": "../escape.txt" })),
        ]),
        // Step 2: Edit file (preserving BOM+CRLF), write temp file, run ConPTY command
        sse_tool_step(vec![
            (
                "tc_5",
                "edit_file",
                json!({
                    "path": "src/app.rs",
                    "old_text": "\"hello old\"",
                    "new_text": "\"hello openmi\""
                }),
            ),
            (
                "tc_6",
                "write_file",
                json!({ "path": "notes.tmp", "content": "temporary note\n" }),
            ),
            (
                "tc_7",
                "run_command",
                json!({ "command": "echo OPENMI_SMOKE_CONPTY_OK" }),
            ),
        ]),
        // Step 3: Delete temp file + check read-only git_status
        sse_tool_step(vec![
            ("tc_8", "delete_file", json!({ "path": "notes.tmp" })),
            ("tc_9", "git_status", json!({})),
        ]),
        // Step 4: Final assistant summary
        sse_final_text("Smoke test actions completed cleanly."),
    ]));

    let mut session = AgentSession::new(
        root,
        AgentConfig::new("deepseek-chat", PermissionMode::FullAccess),
        llm,
        Arc::new(AutoApproveHandler),
    )?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let event_logger = tokio::spawn(async move {
        let mut saw_path_guard_block = false;
        let mut saw_conpty_ok = false;
        while let Some(ev) = rx.recv().await {
            match ev {
                AgentEvent::StepStarted { step } => println!("  [step {step}] started"),
                AgentEvent::ToolCompleted {
                    tool_name,
                    is_error,
                    output_preview,
                    ..
                } => {
                    println!(
                        "  [tool {tool_name}] error={is_error} | {}",
                        output_preview.replace('\n', " ")
                    );
                    if tool_name == "read_file"
                        && is_error
                        && output_preview.contains("PathGuard rejected")
                    {
                        saw_path_guard_block = true;
                    }
                    if tool_name == "run_command"
                        && !is_error
                        && output_preview.contains("OPENMI_SMOKE_CONPTY_OK")
                    {
                        saw_conpty_ok = true;
                    }
                }
                AgentEvent::TurnCompleted {
                    steps, final_text, ..
                } => {
                    println!("  [completed] steps={steps} | {final_text}");
                }
                AgentEvent::Error { message } => {
                    eprintln!("  [error] {message}");
                }
                _ => {}
            }
        }
        (saw_path_guard_block, saw_conpty_ok)
    });

    let summary = session
        .run_turn("Run Phase 1 smoke test", tx, CancellationToken::new())
        .await?;
    let (saw_path_guard_block, saw_conpty_ok) = event_logger.await?;

    if summary.stop_reason != TurnStopReason::Completed {
        bail!("unexpected stop reason: {:?}", summary.stop_reason);
    }
    if summary.steps != 4 {
        bail!("expected 4 steps, got {}", summary.steps);
    }
    if !saw_path_guard_block {
        bail!("PathGuard did not reject ../escape.txt during smoke test");
    }
    if !saw_conpty_ok {
        bail!("ConPTY run_command did not produce OPENMI_SMOKE_CONPTY_OK");
    }

    // Verify UTF-8 BOM + CRLF preservation on disk!
    let raw_after = std::fs::read(&win_file)?;
    if !raw_after.starts_with(&[0xEF, 0xBB, 0xBF]) {
        bail!("UTF-8 BOM was lost after edit_file!");
    }
    let expected = b"pub fn greet() -> &'static str {\r\n    \"hello openmi\"\r\n}\r\n";
    if &raw_after[3..] != expected {
        bail!(
            "CRLF or edited content mismatch: {:?}",
            String::from_utf8_lossy(&raw_after[3..])
        );
    }
    if root.join("notes.tmp").exists() {
        bail!("notes.tmp was not deleted by delete_file");
    }

    println!("=== PASS: all Phase 1 smoke-test assertions verified ===");
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn".into()),
        )
        .init();

    let cli = Cli::parse();
    match cli.command {
        Commands::SmokeTest => run_smoke_test().await,
        Commands::Run {
            project,
            proxy_url,
            token,
            model,
            mode,
            prompt,
        } => {
            let client = Arc::new(ProxySseClient::new(proxy_url, token)?);
            let mut session = AgentSession::new(
                &project,
                AgentConfig::new(model, mode.into()),
                client,
                Arc::new(InteractiveCliApproval),
            )?;

            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let printer = tokio::spawn(async move {
                while let Some(ev) = rx.recv().await {
                    match ev {
                        AgentEvent::TextDelta { delta } => {
                            print!("{delta}");
                            let _ = io::stdout().flush();
                        }
                        AgentEvent::ToolStarted { tool_name, .. } => {
                            eprintln!("\n[tool] running `{tool_name}`...");
                        }
                        AgentEvent::ToolCompleted {
                            tool_name,
                            is_error,
                            ..
                        } => {
                            eprintln!("[tool] `{tool_name}` finished (error={is_error})");
                        }
                        AgentEvent::Error { message } => {
                            eprintln!("\n[error] {message}");
                        }
                        AgentEvent::TurnCompleted { steps, .. } => {
                            eprintln!("\n[done] completed in {steps} step(s)");
                        }
                        _ => {}
                    }
                }
            });

            let _ = session
                .run_turn(&prompt, tx, CancellationToken::new())
                .await?;
            let _ = printer.await;
            Ok(())
        }
    }
}
