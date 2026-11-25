//! Atomic file I/O with UTF-8/UTF-16 BOM and CRLF/LF preservation.
//!
//! Writes go to a unique sibling temporary file in the target directory, are flushed
//! to disk via `sync_all()`, and are atomically swapped into place using `ReplaceFileW`
//! / `MoveFileExW` on Windows (`rename` on Unix).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;
use uuid::Uuid;

/// Default maximum bytes `read_text_file` will read (200 KB per spec).
pub const DEFAULT_MAX_READ_BYTES: usize = 200 * 1024;
/// Default maximum lines `read_text_file` will return (2,000 lines per spec).
pub const DEFAULT_MAX_READ_LINES: usize = 2_000;

/// Errors returned by atomic filesystem operations.
#[derive(Debug, Error)]
pub enum AtomicFsError {
    #[error("path `{path}` has no parent directory")]
    NoParentDir { path: PathBuf },

    #[error("file `{path}` contains invalid UTF-8 or UTF-16 byte sequences: {reason}")]
    InvalidEncoding { path: PathBuf, reason: String },

    #[error("I/O error on `{path}`: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

/// Detected or desired character encoding (including BOM).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16LeBom,
    Utf16BeBom,
}

/// Detected or desired line ending style.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    Crlf,
}

impl LineEnding {
    /// Platform default line ending for newly created files.
    pub fn platform_default() -> Self {
        if cfg!(windows) {
            Self::Crlf
        } else {
            Self::Lf
        }
    }
}

/// Complete text format metadata preserved across edits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextFormat {
    pub encoding: TextEncoding,
    pub line_ending: LineEnding,
}

impl Default for TextFormat {
    fn default() -> Self {
        Self {
            encoding: TextEncoding::Utf8,
            line_ending: LineEnding::platform_default(),
        }
    }
}

/// Result of reading a text file with byte/line caps applied.
#[derive(Debug, Clone)]
pub struct ReadTextResult {
    /// Decoded text normalized to `\n` line endings (possibly truncated).
    pub content: String,
    /// Original encoding and line endings detected from disk.
    pub format: TextFormat,
    /// Total file size on disk in bytes.
    pub total_bytes: u64,
    /// Total number of lines in the decoded content before line truncation.
    pub total_lines: usize,
    /// Whether the content was truncated by byte limit or line limit.
    pub truncated: bool,
}

/// Decodes raw file bytes into a UTF-8 `String` normalized to `\n` line endings,
/// returning the detected [`TextFormat`] so edits can preserve BOM and CRLF/LF.
pub fn decode_text(bytes: &[u8], path: &Path) -> Result<(String, TextFormat), AtomicFsError> {
    let (raw_text, encoding) = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let s = std::str::from_utf8(&bytes[3..]).map_err(|e| AtomicFsError::InvalidEncoding {
            path: path.to_path_buf(),
            reason: e.to_string(),
        })?;
        (s.to_string(), TextEncoding::Utf8Bom)
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        let s = decode_utf16(&bytes[2..], true, path)?;
        (s, TextEncoding::Utf16LeBom)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        let s = decode_utf16(&bytes[2..], false, path)?;
        (s, TextEncoding::Utf16BeBom)
    } else {
        let s = std::str::from_utf8(bytes).map_err(|e| AtomicFsError::InvalidEncoding {
            path: path.to_path_buf(),
            reason: e.to_string(),
        })?;
        (s.to_string(), TextEncoding::Utf8)
    };

    let line_ending = detect_line_ending(&raw_text);
    let normalized = if line_ending == LineEnding::Crlf {
        raw_text.replace("\r\n", "\n")
    } else {
        raw_text
    };

    Ok((
        normalized,
        TextFormat {
            encoding,
            line_ending,
        },
    ))
}

/// Encodes a `\n`-normalized string back into raw bytes with the requested [`TextFormat`].
pub fn encode_text(normalized_lf: &str, format: TextFormat) -> Vec<u8> {
    let prepared: String = match format.line_ending {
        LineEnding::Lf => normalized_lf.replace("\r\n", "\n"),
        LineEnding::Crlf => {
            // Normalize first to avoid doubling `\r\r\n`.
            normalized_lf.replace("\r\n", "\n").replace('\n', "\r\n")
        }
    };

    match format.encoding {
        TextEncoding::Utf8 => prepared.into_bytes(),
        TextEncoding::Utf8Bom => {
            let mut out = Vec::with_capacity(3 + prepared.len());
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(prepared.as_bytes());
            out
        }
        TextEncoding::Utf16LeBom => {
            let mut out = Vec::with_capacity(2 + prepared.len() * 2);
            out.extend_from_slice(&[0xFF, 0xFE]);
            for unit in prepared.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out
        }
        TextEncoding::Utf16BeBom => {
            let mut out = Vec::with_capacity(2 + prepared.len() * 2);
            out.extend_from_slice(&[0xFE, 0xFF]);
            for unit in prepared.encode_utf16() {
                out.extend_from_slice(&unit.to_be_bytes());
            }
            out
        }
    }
}

fn decode_utf16(bytes: &[u8], little_endian: bool, path: &Path) -> Result<String, AtomicFsError> {
    if !bytes.len().is_multiple_of(2) {
        return Err(AtomicFsError::InvalidEncoding {
            path: path.to_path_buf(),
            reason: "UTF-16 stream has odd byte length".to_string(),
        });
    }

    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| {
            if little_endian {
                u16::from_le_bytes([chunk[0], chunk[1]])
            } else {
                u16::from_be_bytes([chunk[0], chunk[1]])
            }
        })
        .collect();

    String::from_utf16(&units).map_err(|e| AtomicFsError::InvalidEncoding {
        path: path.to_path_buf(),
        reason: e.to_string(),
    })
}

fn detect_line_ending(text: &str) -> LineEnding {
    let crlf_count = text.matches("\r\n").count();
    let lf_count = text.matches('\n').count();
    if crlf_count > 0 && crlf_count * 2 >= lf_count {
        LineEnding::Crlf
    } else if lf_count > 0 {
        LineEnding::Lf
    } else {
        LineEnding::platform_default()
    }
}

/// Reads a text file from disk, applying `max_bytes` and `max_lines` caps and preserving
/// detected encoding/line-ending metadata.
pub fn read_text_file(
    path: &Path,
    max_bytes: usize,
    max_lines: usize,
) -> Result<ReadTextResult, AtomicFsError> {
    let meta = fs::metadata(path).map_err(|e| AtomicFsError::Io {
        path: path.to_path_buf(),
        source: e,
    })?;
    let total_bytes = meta.len();

    let mut file = File::open(path).map_err(|e| AtomicFsError::Io {
        path: path.to_path_buf(),
        source: e,
    })?;

    let mut truncated_by_bytes = false;
    let read_cap = max_bytes.saturating_add(1);
    let mut raw = Vec::with_capacity((total_bytes as usize).min(read_cap));
    Read::by_ref(&mut file)
        .take(read_cap as u64)
        .read_to_end(&mut raw)
        .map_err(|e| AtomicFsError::Io {
            path: path.to_path_buf(),
            source: e,
        })?;

    if raw.len() > max_bytes {
        truncated_by_bytes = true;
        raw.truncate(max_bytes);
        // Trim cleanly at a valid UTF-8 / UTF-16 boundary when truncated mid-character.
        trim_truncated_buffer(&mut raw);
    }

    let (decoded, format) = decode_text(&raw, path)?;
    let lines: Vec<&str> = decoded.split('\n').collect();
    let total_lines = lines.len();

    let (content, truncated_by_lines) = if total_lines > max_lines {
        (lines[..max_lines].join("\n"), true)
    } else {
        (decoded, false)
    };

    Ok(ReadTextResult {
        content,
        format,
        total_bytes,
        total_lines,
        truncated: truncated_by_bytes || truncated_by_lines,
    })
}

/// Adjusts a truncated raw byte buffer so it ends on a valid UTF-16 code unit or UTF-8 char boundary.
fn trim_truncated_buffer(raw: &mut Vec<u8>) {
    if raw.starts_with(&[0xFF, 0xFE]) || raw.starts_with(&[0xFE, 0xFF]) {
        if !raw.len().is_multiple_of(2) {
            raw.pop();
        }
        // If the last UTF-16 code unit is a leading surrogate (0xD800..=0xDBFF), pop it too.
        if raw.len() >= 4 {
            let le = raw[0] == 0xFF;
            let last_two = &raw[raw.len() - 2..];
            let unit = if le {
                u16::from_le_bytes([last_two[0], last_two[1]])
            } else {
                u16::from_be_bytes([last_two[0], last_two[1]])
            };
            if (0xD800..=0xDBFF).contains(&unit) {
                raw.truncate(raw.len() - 2);
            }
        }
    } else {
        // UTF-8: pop trailing continuation bytes until valid UTF-8 (at most 3 bytes).
        let start = if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
            3
        } else {
            0
        };
        for _ in 0..4 {
            if std::str::from_utf8(&raw[start..]).is_ok() {
                break;
            }
            if raw.len() > start {
                raw.pop();
            } else {
                break;
            }
        }
    }
}

/// Atomically writes `bytes` to `target` via a sibling temp file, `sync_all()`, and
/// atomic replacement (`ReplaceFileW` / `MoveFileExW` on Windows, `rename` on Unix).
pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), AtomicFsError> {
    let parent = target.parent().ok_or_else(|| AtomicFsError::NoParentDir {
        path: target.to_path_buf(),
    })?;

    if !parent.as_os_str().is_empty() {
        fs::create_dir_all(parent).map_err(|e| AtomicFsError::Io {
            path: parent.to_path_buf(),
            source: e,
        })?;
    }

    let tmp_name = format!(".openmi-tmp-{}", Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(AtomicFsError::Io {
            path: tmp_path,
            source: err,
        });
    }

    if let Err(err) = atomic_replace_file(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AtomicFsError::Io {
            path: target.to_path_buf(),
            source: err,
        });
    }

    Ok(())
}

/// Atomically writes text to `target`, preserving the existing file's BOM and CRLF/LF format
/// if `target` already exists on disk.
pub fn atomic_write_text_preserving_format(
    target: &Path,
    new_lf_text: &str,
) -> Result<TextFormat, AtomicFsError> {
    let format = if target.exists() {
        let existing_bytes = fs::read(target).map_err(|e| AtomicFsError::Io {
            path: target.to_path_buf(),
            source: e,
        })?;
        let (_, fmt) = decode_text(&existing_bytes, target)?;
        fmt
    } else {
        TextFormat::default()
    };

    let encoded = encode_text(new_lf_text, format);
    atomic_write_bytes(target, &encoded)?;
    Ok(format)
}

/// Atomically writes text to `target` using an explicit [`TextFormat`].
pub fn atomic_write_text_with_format(
    target: &Path,
    new_lf_text: &str,
    format: TextFormat,
) -> Result<(), AtomicFsError> {
    let encoded = encode_text(new_lf_text, format);
    atomic_write_bytes(target, &encoded)
}

/// Replaces `target` with `tmp_path` atomically on Windows using `ReplaceFileW` (when `target` exists)
/// and `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` otherwise.
#[cfg(windows)]
fn atomic_replace_file(tmp_path: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, ReplaceFileW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        REPLACEFILE_IGNORE_MERGE_ERRORS,
    };

    let to_wide = |p: &Path| -> Vec<u16> {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };

    let target_w = to_wide(target);
    let tmp_w = to_wide(tmp_path);

    if target.exists() {
        // SAFETY: Both pointers are valid NUL-terminated UTF-16 paths.
        let ok = unsafe {
            ReplaceFileW(
                target_w.as_ptr(),
                tmp_w.as_ptr(),
                ptr::null(),
                REPLACEFILE_IGNORE_MERGE_ERRORS,
                ptr::null(),
                ptr::null(),
            )
        };
        if ok != 0 {
            return Ok(());
        }
        // Fallback to MoveFileExW if ReplaceFileW failed (e.g., target vanished or FS quirk).
    }

    // SAFETY: Both pointers are valid NUL-terminated UTF-16 paths.
    let ok = unsafe {
        MoveFileExW(
            tmp_w.as_ptr(),
            target_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn atomic_replace_file(tmp_path: &Path, target: &Path) -> io::Result<()> {
    fs::rename(tmp_path, target)
}

/// Returns the local Openmi data root (`%LOCALAPPDATA%\Openmi` on Windows).
///
/// All project checkpoints, caches, and logs stay strictly inside this local directory.
pub fn openmi_local_data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.is_empty() {
                return PathBuf::from(local).join("Openmi");
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile)
                .join("AppData")
                .join("Local")
                .join("Openmi");
        }
        PathBuf::from("Openmi")
    }
    #[cfg(not(windows))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg).join("Openmi");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("Openmi");
        }
        PathBuf::from(".openmi")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn preserves_utf8_bom_and_crlf_across_atomic_edit() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("win_file.txt");

        let original_fmt = TextFormat {
            encoding: TextEncoding::Utf8Bom,
            line_ending: LineEnding::Crlf,
        };
        let original_bytes = encode_text("line1\nline2\n", original_fmt);
        assert!(original_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert!(original_bytes.windows(2).any(|w| w == b"\r\n"));
        atomic_write_bytes(&file, &original_bytes).unwrap();

        let fmt_used = atomic_write_text_preserving_format(&file, "line1\nupdated\n").unwrap();
        assert_eq!(fmt_used, original_fmt);

        let after = fs::read(&file).unwrap();
        assert!(after.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(&after[3..], b"line1\r\nupdated\r\n");
    }

    #[test]
    fn preserves_utf16_le_and_be_bom_with_line_endings() {
        let dir = TempDir::new().unwrap();

        for encoding in [TextEncoding::Utf16LeBom, TextEncoding::Utf16BeBom] {
            let file = dir.path().join(format!("{encoding:?}.txt"));
            let fmt = TextFormat {
                encoding,
                line_ending: LineEnding::Crlf,
            };
            atomic_write_text_with_format(&file, "hello\nworld", fmt).unwrap();

            let read = read_text_file(&file, DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_READ_LINES).unwrap();
            assert_eq!(read.format, fmt);
            assert_eq!(read.content, "hello\nworld");

            let preserved = atomic_write_text_preserving_format(&file, "hello\nopenmi").unwrap();
            assert_eq!(preserved, fmt);

            let read2 =
                read_text_file(&file, DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_READ_LINES).unwrap();
            assert_eq!(read2.format, fmt);
            assert_eq!(read2.content, "hello\nopenmi");
        }
    }

    #[test]
    fn preserves_lf_utf8_without_bom() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("unix.rs");
        fs::write(&file, "fn a() {}\nfn b() {}\n").unwrap();

        let fmt = atomic_write_text_preserving_format(&file, "fn a() {}\nfn c() {}\n").unwrap();
        assert_eq!(
            fmt,
            TextFormat {
                encoding: TextEncoding::Utf8,
                line_ending: LineEnding::Lf,
            }
        );
        assert_eq!(fs::read(&file).unwrap(), b"fn a() {}\nfn c() {}\n");
    }

    #[test]
    fn atomic_write_creates_nested_dirs_and_leaves_no_temp_files() {
        let dir = TempDir::new().unwrap();
        let target = dir.path().join("a/b/c/new.txt");
        atomic_write_bytes(&target, b"hello atomic").unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"hello atomic");
        let entries: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0], "new.txt");
    }

    #[test]
    fn read_text_file_enforces_byte_and_line_caps() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("large.txt");
        let content: String = (0..100).map(|i| format!("line-{i:03} é\n")).collect();
        fs::write(&file, &content).unwrap();

        // Enforce line cap
        let res_lines = read_text_file(&file, DEFAULT_MAX_READ_BYTES, 10).unwrap();
        assert!(res_lines.truncated);
        assert_eq!(res_lines.content.lines().count(), 10);

        // Enforce byte cap (even splitting mid multi-byte UTF-8 char)
        let res_bytes = read_text_file(&file, 35, DEFAULT_MAX_READ_LINES).unwrap();
        assert!(res_bytes.truncated);
        assert!(res_bytes.content.len() <= 35);
    }
}
