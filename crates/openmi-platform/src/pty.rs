//! Visible ConPTY terminal (`portable-pty`), Mid-Run Takeover State Machine,
//! 32 KB rolling output buffer, and bounded background process management.
//!
//! Shell resolution:
//! - On Windows: prefers PowerShell 7 (`pwsh`), falling back to `powershell.exe` (`-NoLogo -NoProfile`),
//!   with `cwd` locked to the active project root.
//! - On non-Windows (dev/CI testing): prefers `bash`, falling back to `sh`.

use crate::job_object::JobObject;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use thiserror::Error;
use tokio::sync::{broadcast, watch};
use uuid::Uuid;

/// Maximum retained output bytes for agent command observations (32 KB per spec).
pub const MAX_COMMAND_OUTPUT_BYTES: usize = 32 * 1024;
/// Maximum concurrent background processes allowed (4 per spec).
pub const MAX_BACKGROUND_PROCESSES: usize = 4;

/// Errors returned by PTY and background process operations.
#[derive(Debug, Error)]
pub enum PtyError {
    #[error("failed to initialize PTY: {0}")]
    InitFailed(String),

    #[error("failed to spawn shell `{shell}`: {reason}")]
    SpawnFailed { shell: String, reason: String },

    #[error("failed to write to PTY stdin: {0}")]
    WriteFailed(#[source] io::Error),

    #[error("failed to resize PTY: {0}")]
    ResizeFailed(String),

    #[error("command timed out after {0:?}")]
    Timeout(Duration),

    #[error("command was cancelled")]
    Cancelled,

    #[error("terminal process exited unexpectedly")]
    TerminalClosed,

    #[error("background process limit reached (max {max})")]
    BackgroundLimitReached { max: usize },

    #[error("background process `{id}` not found")]
    ProcessNotFound { id: String },
}

/// Ownership state of the visible ConPTY terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlState {
    /// AI owns `stdin`; stdout/stderr streams live to the UI and agent rolling buffer.
    AgentControl,
    /// User clicked "Take Over" or typed in the terminal; agent loop & timeout are paused,
    /// `stdin` is unlocked for interactive input, and manual session output is recorded.
    UserControl,
}

/// Resolved shell executable and startup arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellSpec {
    pub program: String,
    pub args: Vec<String>,
    pub is_powershell: bool,
}

/// Detects the preferred interactive shell for the current platform.
///
/// Windows: prefers `pwsh` (PowerShell 7), falling back to `powershell.exe` (`-NoLogo -NoProfile`).
/// Unix: prefers `bash`, falling back to `sh`.
pub fn detect_shell() -> ShellSpec {
    #[cfg(windows)]
    {
        if is_program_on_path("pwsh.exe") || is_program_on_path("pwsh") {
            ShellSpec {
                program: "pwsh.exe".to_string(),
                args: vec!["-NoLogo".to_string(), "-NoProfile".to_string()],
                is_powershell: true,
            }
        } else {
            ShellSpec {
                program: "powershell.exe".to_string(),
                args: vec!["-NoLogo".to_string(), "-NoProfile".to_string()],
                is_powershell: true,
            }
        }
    }

    #[cfg(not(windows))]
    {
        if is_program_on_path("bash") {
            ShellSpec {
                program: "bash".to_string(),
                args: vec!["--noprofile".to_string(), "--norc".to_string()],
                is_powershell: false,
            }
        } else {
            ShellSpec {
                program: "sh".to_string(),
                args: Vec::new(),
                is_powershell: false,
            }
        }
    }
}

fn is_program_on_path(program: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(program);
        if candidate.is_file() {
            return true;
        }
    }
    false
}

/// Fixed-capacity rolling byte buffer retaining the tail of terminal output (default 32 KB).
#[derive(Debug, Clone)]
pub struct RollingBuffer {
    buf: VecDeque<u8>,
    max_bytes: usize,
    truncated: bool,
}

impl RollingBuffer {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(max_bytes.min(8192)),
            max_bytes,
            truncated: false,
        }
    }

    /// Appends `data`, evicting oldest bytes if the total exceeds `max_bytes`.
    pub fn push(&mut self, data: &[u8]) {
        if self.max_bytes == 0 {
            if !data.is_empty() {
                self.truncated = true;
            }
            return;
        }

        if data.len() >= self.max_bytes {
            self.buf.clear();
            self.buf
                .extend(&data[data.len().saturating_sub(self.max_bytes)..]);
            self.truncated = true;
            return;
        }

        let needed = (self.buf.len() + data.len()).saturating_sub(self.max_bytes);
        if needed > 0 {
            self.buf.drain(..needed);
            self.truncated = true;
        }
        self.buf.extend(data);
    }

    /// Clears buffered bytes and resets truncation state.
    pub fn clear(&mut self) {
        self.buf.clear();
        self.truncated = false;
    }

    /// Returns whether older output was dropped due to the byte cap.
    pub fn is_truncated(&self) -> bool {
        self.truncated
    }

    /// Returns current byte length.
    pub fn len(&self) -> usize {
        self.buf.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    /// Returns the buffered bytes decoded lossily as UTF-8.
    pub fn to_string_lossy(&self) -> String {
        let (a, b) = self.buf.as_slices();
        let mut bytes = Vec::with_capacity(a.len() + b.len());
        bytes.extend_from_slice(a);
        bytes.extend_from_slice(b);
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// Output produced by executing a command in the visible ConPTY terminal.
#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub exit_code: i32,
    pub output: String,
    pub truncated: bool,
    /// Output captured during any manual user takeover that happened mid-command.
    pub user_takeover_transcript: Option<String>,
}

struct TerminalShared {
    control: ControlState,
    /// Buffer actively collecting output for the currently running agent command.
    command_buffer: RollingBuffer,
    /// Output captured while `control == ControlState::UserControl`.
    takeover_buffer: RollingBuffer,
    /// Transcripts returned via `return_to_ai` during an in-flight command.
    pending_takeover_notes: Vec<String>,
    /// Full rolling tail of the terminal session for inspection.
    session_tail: RollingBuffer,
    /// Whether the underlying PTY reader has reached EOF.
    closed: bool,
}

/// Live ConPTY terminal session bound to a [`JobObject`] with Mid-Run User Takeover.
pub struct PtyTerminal {
    shell: ShellSpec,
    cwd: PathBuf,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    job: JobObject,
    shared: Arc<Mutex<TerminalShared>>,
    output_tx: broadcast::Sender<Vec<u8>>,
    control_tx: watch::Sender<ControlState>,
    alive: Arc<AtomicBool>,
}

impl PtyTerminal {
    /// Spawns a new interactive shell inside ConPTY with `cwd` locked to `project_root`.
    pub fn spawn(project_root: impl AsRef<Path>, cols: u16, rows: u16) -> Result<Self, PtyError> {
        let cwd = project_root.as_ref().to_path_buf();
        let shell = detect_shell();
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| PtyError::InitFailed(e.to_string()))?;

        let mut cmd = CommandBuilder::new(&shell.program);
        for arg in &shell.args {
            cmd.arg(arg);
        }
        cmd.cwd(&cwd);

        // Make bash/sh prompts quiet and predictable in non-Windows test sessions.
        if !shell.is_powershell {
            cmd.env("PS1", "");
            cmd.env("TERM", "xterm-256color");
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| PtyError::SpawnFailed {
                shell: shell.program.clone(),
                reason: e.to_string(),
            })?;

        let job = JobObject::new().map_err(|e| PtyError::InitFailed(e.to_string()))?;
        if let Some(pid) = child.process_id() {
            if let Err(err) = job.assign_pid(pid) {
                tracing::warn!("could not assign PTY child pid {pid} to JobObject: {err}");
            }
        }

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| PtyError::InitFailed(e.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| PtyError::InitFailed(e.to_string()))?;

        // Drop the slave handle in the parent so EOF propagates when the child exits.
        drop(pair.slave);

        let (output_tx, _) = broadcast::channel(512);
        let (control_tx, _) = watch::channel(ControlState::AgentControl);

        let shared = Arc::new(Mutex::new(TerminalShared {
            control: ControlState::AgentControl,
            command_buffer: RollingBuffer::new(MAX_COMMAND_OUTPUT_BYTES),
            takeover_buffer: RollingBuffer::new(MAX_COMMAND_OUTPUT_BYTES),
            pending_takeover_notes: Vec::new(),
            session_tail: RollingBuffer::new(MAX_COMMAND_OUTPUT_BYTES),
            closed: false,
        }));
        let alive = Arc::new(AtomicBool::new(true));

        let shared_bg = Arc::clone(&shared);
        let output_tx_bg = output_tx.clone();
        let alive_bg = Arc::clone(&alive);

        std::thread::Builder::new()
            .name("openmi-pty-reader".to_string())
            .spawn(move || {
                let mut buf = [0u8; 4096];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let chunk = buf[..n].to_vec();
                            {
                                let mut state = shared_bg.lock().unwrap_or_else(|e| e.into_inner());
                                state.session_tail.push(&chunk);
                                match state.control {
                                    ControlState::AgentControl => state.command_buffer.push(&chunk),
                                    ControlState::UserControl => state.takeover_buffer.push(&chunk),
                                }
                            }
                            let _ = output_tx_bg.send(chunk);
                        }
                        Err(_) => break,
                    }
                }
                alive_bg.store(false, Ordering::SeqCst);
                let mut state = shared_bg.lock().unwrap_or_else(|e| e.into_inner());
                state.closed = true;
            })
            .map_err(|e| PtyError::InitFailed(e.to_string()))?;

        Ok(Self {
            shell,
            cwd,
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            job,
            shared,
            output_tx,
            control_tx,
            alive,
        })
    }

    /// Returns the shell specification being used.
    pub fn shell(&self) -> &ShellSpec {
        &self.shell
    }

    /// Returns the locked working directory of this terminal.
    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    /// Subscribes to live raw terminal output bytes (for streaming to `xterm.js` or CLI).
    pub fn subscribe_output(&self) -> broadcast::Receiver<Vec<u8>> {
        self.output_tx.subscribe()
    }

    /// Subscribes to [`ControlState`] changes (`AgentControl` <-> `UserControl`).
    pub fn subscribe_control(&self) -> watch::Receiver<ControlState> {
        self.control_tx.subscribe()
    }

    /// Returns the current takeover state.
    pub fn control_state(&self) -> ControlState {
        self.shared
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .control
    }

    /// Transitions to [`ControlState::UserControl`], pausing agent timeout and unlocking `stdin`.
    pub fn take_over(&self) -> ControlState {
        let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        if state.control != ControlState::UserControl {
            state.control = ControlState::UserControl;
            state.takeover_buffer.clear();
            let _ = self.control_tx.send(ControlState::UserControl);
        }
        state.control
    }

    /// Writes user keyboard bytes directly into the PTY `stdin`.
    ///
    /// Automatically switches into [`ControlState::UserControl`] if the terminal was in `AgentControl`
    /// (matching the spec: *"Clicking Take Over (or typing in the terminal) immediately pauses the
    /// agent's loop and timeout, unlocks stdin for user keyboard input"*).
    pub fn write_user_input(&self, bytes: &[u8]) -> Result<(), PtyError> {
        if self.control_state() == ControlState::AgentControl {
            self.take_over();
        }
        self.write_raw(bytes)
    }

    /// Transitions back to [`ControlState::AgentControl`] and returns the captured manual
    /// session output so the agent loop can inject it as a tool observation.
    pub fn return_to_ai(&self) -> String {
        let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        let captured = state.takeover_buffer.to_string_lossy();
        state.takeover_buffer.clear();
        if !captured.trim().is_empty() {
            state.pending_takeover_notes.push(captured.clone());
        }
        if state.control != ControlState::AgentControl {
            state.control = ControlState::AgentControl;
            let _ = self.control_tx.send(ControlState::AgentControl);
        }
        captured
    }

    /// Drains any accumulated manual takeover transcripts since the last check.
    pub fn drain_takeover_notes(&self) -> Option<String> {
        let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        if state.pending_takeover_notes.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut state.pending_takeover_notes).join("\n"))
        }
    }

    /// Resizes the ConPTY viewport (called when `xterm.js` resizes).
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        let master = self.master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| PtyError::ResizeFailed(e.to_string()))
    }

    /// Executes a command inside the visible ConPTY session, streaming live output and
    /// respecting the Takeover State Machine (pausing timeout while in `UserControl`).
    pub async fn run_command(
        &self,
        command: &str,
        timeout: Duration,
        cancel: tokio_util::sync::CancellationToken,
    ) -> Result<CommandOutput, PtyError> {
        // Wait if the user currently owns the terminal before dispatching a new command.
        let mut control_rx = self.subscribe_control();
        while self.control_state() == ControlState::UserControl {
            tokio::select! {
                _ = cancel.cancelled() => return Err(PtyError::Cancelled),
                changed = control_rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                }
            }
        }

        if !self.alive.load(Ordering::SeqCst) {
            return Err(PtyError::TerminalClosed);
        }

        let marker = format!("__OPENMI_DONE_{}__", Uuid::new_v4().simple());
        {
            let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
            state.command_buffer.clear();
        }

        let wrapped = if self.shell.is_powershell {
            // Execute command in PowerShell and emit sentinel with numeric exit code.
            format!(
                "{command}; $__ec = if ($LASTEXITCODE -ne $null) {{ $LASTEXITCODE }} elseif ($?) {{ 0 }} else {{ 1 }}; Write-Output \"{marker}:$__ec\"\r\n"
            )
        } else {
            format!("{command}\nprintf '\\n{marker}:%d\\n' $?\n")
        };

        self.write_raw(wrapped.as_bytes())?;

        // Track elapsed active-agent time (pauses whenever control == UserControl!).
        let mut active_elapsed = Duration::ZERO;
        let mut last_tick = Instant::now();
        let mut was_user_control = false;

        loop {
            let now = Instant::now();
            let current_control = self.control_state();
            if current_control == ControlState::AgentControl {
                if was_user_control {
                    was_user_control = false;
                } else {
                    active_elapsed += now.saturating_duration_since(last_tick);
                }
            } else {
                was_user_control = true;
            }
            last_tick = now;

            if active_elapsed >= timeout {
                return Err(PtyError::Timeout(timeout));
            }

            {
                let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
                let text = state.command_buffer.to_string_lossy();
                if let Some((cleaned, exit_code)) = extract_sentinel(&text, &marker) {
                    let truncated = state.command_buffer.is_truncated();
                    let transcript = if state.pending_takeover_notes.is_empty() {
                        None
                    } else {
                        Some(std::mem::take(&mut state.pending_takeover_notes).join("\n"))
                    };
                    return Ok(CommandOutput {
                        exit_code,
                        output: cleaned,
                        truncated,
                        user_takeover_transcript: transcript,
                    });
                }
                if state.closed {
                    return Err(PtyError::TerminalClosed);
                }
            }

            tokio::select! {
                _ = cancel.cancelled() => {
                    // Send Ctrl+C to interrupt foreground process in PTY.
                    let _ = self.write_raw(&[0x03]);
                    return Err(PtyError::Cancelled);
                }
                _ = tokio::time::sleep(Duration::from_millis(25)) => {}
            }
        }
    }

    /// Terminates the entire PTY shell process tree via the bound [`JobObject`].
    pub fn kill(&self) {
        let _ = self.job.terminate(1);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
        }
    }

    fn write_raw(&self, bytes: &[u8]) -> Result<(), PtyError> {
        let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        writer.write_all(bytes).map_err(PtyError::WriteFailed)?;
        writer.flush().map_err(PtyError::WriteFailed)?;
        Ok(())
    }
}

impl Drop for PtyTerminal {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Scans `raw` for a line matching `<marker>:<exit_code>` (ignoring echoed command lines).
fn extract_sentinel(raw: &str, marker: &str) -> Option<(String, i32)> {
    let prefix = format!("{marker}:");
    let mut cleaned_lines: Vec<String> = Vec::new();
    let mut found_exit: Option<i32> = None;

    for line in raw.lines() {
        let stripped = strip_ansi_sequences(line);
        let trimmed = stripped.trim();

        // Ignore the echoed command line itself (contains `$__ec` or `%d` or `Write-Output` or `printf`).
        if trimmed.contains("Write-Output")
            || trimmed.contains("printf")
            || trimmed.contains("$__ec")
            || trimmed.contains("%d")
        {
            continue;
        }

        if let Some(pos) = trimmed.find(&prefix) {
            let after = &trimmed[pos + prefix.len()..];
            let digits: String = after
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '-')
                .collect();
            if let Ok(code) = digits.parse::<i32>() {
                let before = trimmed[..pos].trim_end();
                if !before.is_empty() {
                    cleaned_lines.push(before.to_string());
                }
                found_exit = Some(code);
                break;
            }
        }
        cleaned_lines.push(line.to_string());
    }

    found_exit.map(|code| (cleaned_lines.join("\n").trim().to_string(), code))
}

/// Minimal ANSI CSI/OSC escape stripper for sentinel parsing.
fn strip_ansi_sequences(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' {
                            break;
                        }
                        if ch == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Snapshot returned by `read_process`.
#[derive(Debug, Clone)]
pub struct BackgroundProcessStatus {
    pub id: String,
    pub command: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub output: String,
    pub truncated: bool,
}

struct BackgroundProcessEntry {
    command: String,
    job: JobObject,
    child: Arc<Mutex<std::process::Child>>,
    buffer: Arc<Mutex<RollingBuffer>>,
    exit_code: Arc<Mutex<Option<i32>>>,
}

/// Manages bounded background processes (up to [`MAX_BACKGROUND_PROCESSES`] = 4),
/// each bound to its own [`JobObject`] and 32 KB [`RollingBuffer`].
pub struct BackgroundProcessManager {
    cwd: PathBuf,
    max_processes: usize,
    entries: Mutex<HashMap<String, BackgroundProcessEntry>>,
}

impl BackgroundProcessManager {
    pub fn new(cwd: impl AsRef<Path>, max_processes: usize) -> Self {
        Self {
            cwd: cwd.as_ref().to_path_buf(),
            max_processes,
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// Starts a background command bound to a Job Object and returns its process handle ID.
    pub fn start(&self, command: &str) -> Result<String, PtyError> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());

        // Count only currently running processes toward the concurrency cap.
        let active_count = entries
            .values()
            .filter(|e| Self::poll_exit_code(e).is_none())
            .count();
        if active_count >= self.max_processes {
            return Err(PtyError::BackgroundLimitReached {
                max: self.max_processes,
            });
        }

        let shell = detect_shell();
        let mut cmd = std::process::Command::new(&shell.program);
        if shell.is_powershell {
            cmd.args(["-NoLogo", "-NoProfile", "-Command", command]);
        } else {
            cmd.args(["-c", command]);
        }
        cmd.current_dir(&self.cwd)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| PtyError::SpawnFailed {
            shell: shell.program.clone(),
            reason: e.to_string(),
        })?;

        let job = JobObject::new().map_err(|e| PtyError::InitFailed(e.to_string()))?;
        if let Err(err) = job.assign_pid(child.id()) {
            tracing::warn!("failed to assign background process to JobObject: {err}");
        }

        let buffer = Arc::new(Mutex::new(RollingBuffer::new(MAX_COMMAND_OUTPUT_BYTES)));
        if let Some(stdout) = child.stdout.take() {
            spawn_pipe_reader(stdout, Arc::clone(&buffer));
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_pipe_reader(stderr, Arc::clone(&buffer));
        }

        let id = format!("proc-{}", &Uuid::new_v4().simple().to_string()[..8]);
        entries.insert(
            id.clone(),
            BackgroundProcessEntry {
                command: command.to_string(),
                job,
                child: Arc::new(Mutex::new(child)),
                buffer,
                exit_code: Arc::new(Mutex::new(None)),
            },
        );
        Ok(id)
    }

    /// Reads the buffered output and status of a background process.
    pub fn read(&self, id: &str) -> Result<BackgroundProcessStatus, PtyError> {
        let entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let entry = entries
            .get(id)
            .ok_or_else(|| PtyError::ProcessNotFound { id: id.to_string() })?;

        let exit_code = Self::poll_exit_code(entry);
        let buf = entry.buffer.lock().unwrap_or_else(|e| e.into_inner());
        Ok(BackgroundProcessStatus {
            id: id.to_string(),
            command: entry.command.clone(),
            running: exit_code.is_none(),
            exit_code,
            output: buf.to_string_lossy(),
            truncated: buf.is_truncated(),
        })
    }

    /// Kills a background process and its entire child tree via its [`JobObject`].
    pub fn kill(&self, id: &str) -> Result<(), PtyError> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let entry = entries
            .remove(id)
            .ok_or_else(|| PtyError::ProcessNotFound { id: id.to_string() })?;

        let _ = entry.job.terminate(1);
        if let Ok(mut child) = entry.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        Ok(())
    }

    /// Kills all tracked background processes.
    pub fn kill_all(&self) {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        for (_, entry) in entries.drain() {
            let _ = entry.job.terminate(1);
            if let Ok(mut child) = entry.child.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    fn poll_exit_code(entry: &BackgroundProcessEntry) -> Option<i32> {
        let mut exit_guard = entry.exit_code.lock().unwrap_or_else(|e| e.into_inner());
        if exit_guard.is_some() {
            return *exit_guard;
        }
        if let Ok(mut child) = entry.child.lock() {
            if let Ok(Some(status)) = child.try_wait() {
                let code = status.code().unwrap_or(-1);
                *exit_guard = Some(code);
                return Some(code);
            }
        }
        None
    }
}

impl Drop for BackgroundProcessManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn spawn_pipe_reader<R: Read + Send + 'static>(mut reader: R, buffer: Arc<Mutex<RollingBuffer>>) {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut guard = buffer.lock().unwrap_or_else(|e| e.into_inner());
                    guard.push(&chunk[..n]);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    use tokio_util::sync::CancellationToken;

    #[test]
    fn rolling_buffer_enforces_byte_cap_and_tracks_truncation() {
        let mut buf = RollingBuffer::new(10);
        buf.push(b"hello");
        assert!(!buf.is_truncated());
        assert_eq!(buf.to_string_lossy(), "hello");

        buf.push(b"_world_123");
        assert!(buf.is_truncated());
        assert_eq!(buf.len(), 10);
        assert_eq!(buf.to_string_lossy(), "_world_123");
    }

    #[tokio::test]
    async fn pty_terminal_runs_command_and_supports_takeover_roundtrip() {
        let dir = TempDir::new().unwrap();
        let term = PtyTerminal::spawn(dir.path(), 100, 30).expect("spawn pty");
        assert_eq!(term.control_state(), ControlState::AgentControl);

        let cancel = CancellationToken::new();
        let out = term
            .run_command("echo openmi_pty_ok", Duration::from_secs(10), cancel)
            .await
            .expect("run command in pty");
        assert_eq!(out.exit_code, 0);
        assert!(
            out.output.contains("openmi_pty_ok"),
            "unexpected PTY output: {:?}",
            out.output
        );

        // User takes over, types a manual command, and returns control to AI
        assert_eq!(term.take_over(), ControlState::UserControl);
        term.write_user_input(b"echo manual_takeover_msg\n")
            .expect("write manual input");
        tokio::time::sleep(Duration::from_millis(250)).await;

        let captured = term.return_to_ai();
        assert_eq!(term.control_state(), ControlState::AgentControl);
        assert!(
            captured.contains("manual_takeover_msg"),
            "expected takeover capture to contain manual output, got: {captured:?}"
        );
    }

    #[test]
    fn background_process_manager_enforces_cap_and_kills_processes() {
        let dir = TempDir::new().unwrap();
        let mgr = BackgroundProcessManager::new(dir.path(), 2);

        #[cfg(windows)]
        let sleep_cmd = "Write-Output 'bg_ready'; Start-Sleep -Seconds 30";
        #[cfg(not(windows))]
        let sleep_cmd = "echo bg_ready; sleep 30";

        let p1 = mgr.start(sleep_cmd).expect("start p1");
        let p2 = mgr.start(sleep_cmd).expect("start p2");

        // 3rd process must fail with BackgroundLimitReached
        let err = mgr.start(sleep_cmd).unwrap_err();
        assert!(matches!(
            err,
            PtyError::BackgroundLimitReached { max: 2 }
        ));

        std::thread::sleep(Duration::from_millis(150));
        let status = mgr.read(&p1).expect("read p1");
        assert!(status.running);
        assert!(status.output.contains("bg_ready"));

        mgr.kill(&p1).expect("kill p1");
        mgr.kill(&p2).expect("kill p2");
    }
}
