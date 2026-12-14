//! Phase 3 Multi-tab ConPTY / PTY terminal manager using `portable-pty` 0.9 and `JobObject`.
//! Detects PowerShell 7 (`pwsh`), Windows PowerShell, CMD, Git Bash, and WSL on Windows,
//! or bash/zsh/sh on Unix.

use std::io::{Read, Write};
use std::path::PathBuf;

use openmi_platform::JobObject;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::state::{AppState, PtyHandle};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedShell {
    pub id: String,
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalOutputEvent {
    pub tab_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalExitEvent {
    pub tab_id: String,
}

fn program_exists(name: &str) -> bool {
    let candidate = PathBuf::from(name);
    if candidate.is_absolute() {
        return candidate.is_file();
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let full = dir.join(name);
            if full.is_file() {
                return true;
            }
            #[cfg(windows)]
            {
                let exe = dir.join(format!("{name}.exe"));
                if exe.is_file() {
                    return true;
                }
            }
        }
    }
    false
}

/// Detect installed shells on the current platform.
pub fn detect_available_shells() -> Vec<DetectedShell> {
    let mut shells = Vec::new();

    #[cfg(windows)]
    {
        if program_exists("pwsh") {
            shells.push(DetectedShell {
                id: "pwsh".into(),
                label: "PowerShell 7".into(),
                program: "pwsh.exe".into(),
                args: vec!["-NoLogo".into()],
            });
        }
        if program_exists("powershell") {
            shells.push(DetectedShell {
                id: "powershell".into(),
                label: "Windows PowerShell".into(),
                program: "powershell.exe".into(),
                args: vec!["-NoLogo".into()],
            });
        }
        shells.push(DetectedShell {
            id: "cmd".into(),
            label: "Command Prompt (CMD)".into(),
            program: "cmd.exe".into(),
            args: vec![],
        });
        let git_bash_paths = [
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ];
        if let Some(gb) = git_bash_paths.iter().find(|p| PathBuf::from(p).is_file()) {
            shells.push(DetectedShell {
                id: "git-bash".into(),
                label: "Git Bash".into(),
                program: (*gb).into(),
                args: vec!["--login".into(), "-i".into()],
            });
        }
        if program_exists("wsl") {
            shells.push(DetectedShell {
                id: "wsl".into(),
                label: "WSL".into(),
                program: "wsl.exe".into(),
                args: vec![],
            });
        }
    }

    #[cfg(not(windows))]
    {
        if program_exists("bash") {
            shells.push(DetectedShell {
                id: "bash".into(),
                label: "Bash".into(),
                program: "bash".into(),
                args: vec!["-l".into()],
            });
        }
        if program_exists("zsh") {
            shells.push(DetectedShell {
                id: "zsh".into(),
                label: "Zsh".into(),
                program: "zsh".into(),
                args: vec!["-l".into()],
            });
        }
        shells.push(DetectedShell {
            id: "sh".into(),
            label: "POSIX Shell".into(),
            program: "sh".into(),
            args: vec![],
        });
    }

    shells
}

#[tauri::command]
pub fn terminal_detect_shells() -> Vec<DetectedShell> {
    detect_available_shells()
}

#[tauri::command]
pub fn terminal_create(
    app: AppHandle,
    state: State<'_, AppState>,
    shell_id: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<String, String> {
    let shells = detect_available_shells();
    let chosen = shell_id
        .as_deref()
        .and_then(|id| shells.iter().find(|s| s.id == id))
        .or_else(|| shells.first())
        .cloned()
        .ok_or_else(|| "No supported shell found on this system".to_string())?;

    let cwd = state.current_workspace();
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.unwrap_or(28).max(4),
            cols: cols.unwrap_or(110).max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {e}"))?;

    let mut cmd = CommandBuilder::new(&chosen.program);
    for arg in &chosen.args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn shell `{}`: {e}", chosen.program))?;
    drop(pair.slave);

    let job = child.process_id().and_then(|pid| {
        let j = JobObject::new().ok()?;
        let _ = j.assign_pid(pid);
        Some(j)
    });

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to open PTY writer: {e}"))?;

    let tab_id = format!("term-{}", uuid::Uuid::new_v4());
    {
        let mut ptys = state.ptys.lock().unwrap_or_else(|e| e.into_inner());
        ptys.insert(
            tab_id.clone(),
            PtyHandle {
                master: pair.master,
                writer,
                job,
                shell_name: chosen.label,
                cwd,
            },
        );
    }

    let emit_tab_id = tab_id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let _ = app.emit(
                        "terminal-output",
                        TerminalOutputEvent {
                            tab_id: emit_tab_id.clone(),
                            data: chunk,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        let _ = child.wait();
        let _ = app.emit(
            "terminal-exit",
            TerminalExitEvent {
                tab_id: emit_tab_id,
            },
        );
    });

    Ok(tab_id)
}

#[tauri::command]
pub fn terminal_write(
    state: State<'_, AppState>,
    tab_id: String,
    data: String,
) -> Result<(), String> {
    let mut ptys = state.ptys.lock().unwrap_or_else(|e| e.into_inner());
    let handle = ptys
        .get_mut(&tab_id)
        .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?;
    handle
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| handle.writer.flush())
        .map_err(|e| format!("Failed to write to terminal: {e}"))
}

#[tauri::command]
pub fn terminal_resize(
    state: State<'_, AppState>,
    tab_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let ptys = state.ptys.lock().unwrap_or_else(|e| e.into_inner());
    let handle = ptys
        .get(&tab_id)
        .ok_or_else(|| format!("Terminal tab `{tab_id}` not found"))?;
    handle
        .master
        .resize(PtySize {
            rows: rows.max(4),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize terminal: {e}"))
}

#[tauri::command]
pub fn terminal_close(state: State<'_, AppState>, tab_id: String) -> Result<(), String> {
    let mut ptys = state.ptys.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut handle) = ptys.remove(&tab_id) {
        if let Some(job) = handle.job.take() {
            let _ = job.terminate(1);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_at_least_one_shell() {
        let shells = detect_available_shells();
        assert!(!shells.is_empty());
    }

    #[test]
    fn pty_lifecycle_spawns_writes_and_exits() {
        let shells = detect_available_shells();
        let shell = &shells[0];
        let pty = native_pty_system();
        let pair = pty
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let cmd = CommandBuilder::new(&shell.program);
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let mut writer = pair.master.take_writer().expect("writer");
        let _ = writeln!(writer, "exit");
        let _ = writer.flush();
        let _ = child.kill();
        let _ = child.wait();
    }
}
