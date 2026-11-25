//! `openmi-platform`: Windows-first platform primitives for Openmi Desktop.
//!
//! Modules:
//! - [`paths`]: Windows Path Guard (`GetFinalPathNameByHandleW`, traversal/ADS/reserved-name/junction defense).
//! - [`fs_atomic`]: Atomic file I/O (`ReplaceFileW`/`MoveFileExW`) preserving UTF-8/UTF-16 BOM and CRLF/LF.
//! - [`job_object`]: Windows Job Objects (`KILL_ON_JOB_CLOSE`) for deterministic process-tree cleanup.
//! - [`pty`]: Visible ConPTY (`portable-pty`), Mid-Run User Takeover State Machine, and bounded background processes.

pub mod fs_atomic;
pub mod job_object;
pub mod paths;
pub mod pty;
