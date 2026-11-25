//! Windows Path Guard for Openmi Desktop.
//!
//! Enforces strict project-root confinement for all file operations:
//! - Canonicalizes existing paths via `GetFinalPathNameByHandleW` on Windows
//!   (and `std::fs::canonicalize` on non-Windows for cross-platform testing).
//! - Rejects `..` parent traversal segments unconditionally.
//! - Rejects absolute escapes (drive letters, drive-relative paths like `C:foo`,
//!   UNC paths `\\server\share`, Win32 device namespace `\\.\...` / `\\?\...`,
//!   and rooted paths `/...` or `\...` outside the project root).
//! - Rejects NTFS Alternate Data Streams (`:`).
//! - Rejects Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`,
//!   `COM1`–`COM9`, `LPT1`–`LPT9`, `CONIN$`, `CONOUT$`, and superscript variants),
//!   case-insensitively and with any extension or trailing dot/space.
//! - Rejects trailing dots and spaces on path segments (Windows normalization bypass).
//! - Rejects symlinks, directory junctions, and dangling symlinks that escape the project root.

use std::io;
use std::path::{Component, Path, PathBuf};
use thiserror::Error;

/// Errors returned by [`PathGuard`] when a path is unsafe or invalid.
#[derive(Debug, Error)]
pub enum PathGuardError {
    #[error("path cannot be empty")]
    EmptyPath,

    #[error("path `{path}` contains an invalid character: {reason}")]
    InvalidCharacter { path: String, reason: &'static str },

    #[error("path `{path}` contains forbidden parent traversal (`..`)")]
    ParentTraversal { path: String },

    #[error("path `{path}` escapes the project root via an absolute, UNC, or device path")]
    AbsoluteEscape { path: String },

    #[error("path `{path}` contains a forbidden NTFS Alternate Data Stream (`:`)")]
    AlternateDataStream { path: String },

    #[error("path `{path}` uses Windows reserved device name `{name}`")]
    ReservedDeviceName { path: String, name: String },

    #[error("path `{path}` has a segment `{segment}` ending with a dot or space")]
    TrailingDotOrSpace { path: String, segment: String },

    #[error("project root `{path}` does not exist")]
    RootNotFound { path: PathBuf },

    #[error("project root `{path}` is not a directory")]
    RootNotDirectory { path: PathBuf },

    #[error("resolved path `{path}` escapes the project root (possible symlink or junction)")]
    OutsideRoot { path: PathBuf },

    #[error("path `{path}` is a dangling symlink or junction")]
    DanglingSymlink { path: PathBuf },

    #[error("path `{path}` was not found")]
    NotFound { path: PathBuf },

    #[error("I/O error accessing `{path}`: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

/// Enforces that all resolved file paths stay strictly inside a project root directory.
#[derive(Debug, Clone)]
pub struct PathGuard {
    /// Original root path passed to [`PathGuard::new`].
    raw_root: PathBuf,
    /// Canonicalized root path (via `GetFinalPathNameByHandleW` on Windows).
    canonical_root: PathBuf,
}

impl PathGuard {
    /// Creates a new [`PathGuard`] anchored to `root`.
    ///
    /// `root` must already exist and be a directory.
    pub fn new(root: impl AsRef<Path>) -> Result<Self, PathGuardError> {
        let raw_root = root.as_ref().to_path_buf();
        let meta = std::fs::metadata(&raw_root).map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                PathGuardError::RootNotFound {
                    path: raw_root.clone(),
                }
            } else {
                PathGuardError::Io {
                    path: raw_root.clone(),
                    source: e,
                }
            }
        })?;

        if !meta.is_dir() {
            return Err(PathGuardError::RootNotDirectory { path: raw_root });
        }

        let canonical_root = canonicalize_path(&raw_root)?;

        Ok(Self {
            raw_root,
            canonical_root,
        })
    }

    /// Returns the canonicalized project root path.
    pub fn root(&self) -> &Path {
        &self.canonical_root
    }

    /// Resolves a path that must already exist on disk (e.g., for `read_file`, `list_files`, `delete_file`).
    ///
    /// Validates lexical safety, canonicalizes via `GetFinalPathNameByHandleW` on Windows
    /// (`std::fs::canonicalize` elsewhere), and verifies the final target resides inside `root`.
    pub fn resolve_existing(&self, user_path: impl AsRef<Path>) -> Result<PathBuf, PathGuardError> {
        let segments = self.extract_validated_segments(user_path.as_ref())?;

        if segments.is_empty() {
            return Ok(self.canonical_root.clone());
        }

        let mut candidate = self.canonical_root.clone();
        for seg in &segments {
            candidate.push(seg);
        }

        let canonical_target = canonicalize_path(&candidate)?;
        if !is_within_root(&self.canonical_root, &canonical_target) {
            return Err(PathGuardError::OutsideRoot {
                path: canonical_target,
            });
        }

        Ok(canonical_target)
    }

    /// Resolves a path for writing or creating new files/directories (e.g., `write_file`, `edit_file`).
    ///
    /// The target (and its parent directories) need not exist yet. Every existing ancestor and
    /// intermediate component is canonicalized and verified to stay inside `root`, blocking
    /// symlink/junction escapes and dangling symlinks.
    pub fn resolve_for_write(
        &self,
        user_path: impl AsRef<Path>,
    ) -> Result<PathBuf, PathGuardError> {
        let segments = self.extract_validated_segments(user_path.as_ref())?;

        if segments.is_empty() {
            return Ok(self.canonical_root.clone());
        }

        let mut current = self.canonical_root.clone();
        for (idx, seg) in segments.iter().enumerate() {
            let next = current.join(seg);
            match std::fs::symlink_metadata(&next) {
                Ok(_) => {
                    // Entry exists on disk (file, dir, symlink, or junction).
                    // Canonicalize it to resolve any reparse point / symlink.
                    match canonicalize_path(&next) {
                        Ok(canon) => {
                            if !is_within_root(&self.canonical_root, &canon) {
                                return Err(PathGuardError::OutsideRoot { path: canon });
                            }
                            current = canon;
                        }
                        Err(PathGuardError::NotFound { .. }) => {
                            // `symlink_metadata` succeeded, but opening/canonicalizing failed with NotFound:
                            // this is a dangling symlink or broken junction.
                            return Err(PathGuardError::DanglingSymlink { path: next });
                        }
                        Err(err) => return Err(err),
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    // Remaining segments do not exist on disk yet; append them to the verified canonical base.
                    current = next;
                    for remaining in &segments[idx + 1..] {
                        current.push(remaining);
                    }
                    break;
                }
                Err(e) => {
                    return Err(PathGuardError::Io {
                        path: next,
                        source: e,
                    });
                }
            }
        }

        if !is_within_root(&self.canonical_root, &current) {
            return Err(PathGuardError::OutsideRoot { path: current });
        }

        Ok(current)
    }

    /// Extracts and lexically validates relative segments from `user_path`.
    ///
    /// If `user_path` is an absolute path that lies within `self.raw_root` or `self.canonical_root`,
    /// its prefix is stripped and the remaining relative portion is strictly validated.
    /// Any other absolute, UNC, device, or drive-relative path is rejected as [`PathGuardError::AbsoluteEscape`].
    fn extract_validated_segments(&self, user_path: &Path) -> Result<Vec<String>, PathGuardError> {
        let raw = user_path
            .to_str()
            .ok_or_else(|| PathGuardError::InvalidCharacter {
                path: user_path.to_string_lossy().into_owned(),
                reason: "path is not valid UTF-8",
            })?;

        if raw.is_empty() {
            return Err(PathGuardError::EmptyPath);
        }

        check_control_chars(raw)?;

        // Reject Win32 device namespace (`\\.\...` or `//./...`) unconditionally.
        if is_win32_device_namespace(raw) {
            return Err(PathGuardError::AbsoluteEscape {
                path: raw.to_string(),
            });
        }

        // If the caller supplied an absolute path on the host OS, allow it ONLY if it is
        // lexically inside our project root (without any `..` segments).
        if user_path.is_absolute() {
            if let Some(rel) = strip_root_prefix(raw, &self.canonical_root)
                .or_else(|| strip_root_prefix(raw, &self.raw_root))
            {
                if rel.is_empty() {
                    return Ok(Vec::new());
                }
                return validate_path_syntax(rel);
            }
            return Err(PathGuardError::AbsoluteEscape {
                path: raw.to_string(),
            });
        }

        validate_path_syntax(raw)
    }
}

/// Validates a relative path string against all Windows and cross-platform lexical rules.
///
/// Returns the cleaned list of safe path segments (empty vector represents `.`, the project root).
pub fn validate_path_syntax(raw: &str) -> Result<Vec<String>, PathGuardError> {
    if raw.is_empty() {
        return Err(PathGuardError::EmptyPath);
    }

    check_control_chars(raw)?;

    // Reject Windows UNC paths, extended-length prefixes, device paths, and rooted paths.
    if raw.starts_with('/')
        || raw.starts_with('\\')
        || is_win32_device_namespace(raw)
        || is_windows_drive_prefixed(raw)
    {
        return Err(PathGuardError::AbsoluteEscape {
            path: raw.to_string(),
        });
    }

    let mut segments = Vec::new();

    for segment in raw.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            continue;
        }

        if segment == ".." {
            return Err(PathGuardError::ParentTraversal {
                path: raw.to_string(),
            });
        }

        // Reject NTFS Alternate Data Streams (`file.txt:stream`, `:$DATA`, etc.).
        if segment.contains(':') {
            return Err(PathGuardError::AlternateDataStream {
                path: raw.to_string(),
            });
        }

        // Reject Windows forbidden filename characters.
        if segment
            .chars()
            .any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
        {
            return Err(PathGuardError::InvalidCharacter {
                path: raw.to_string(),
                reason: "contains forbidden Windows filename character (< > \" | ? *)",
            });
        }

        // Check reserved Windows device names BEFORE trailing dot/space so `CON.` and `NUL `
        // produce the most specific error.
        if let Some(reserved) = detect_windows_reserved_name(segment) {
            return Err(PathGuardError::ReservedDeviceName {
                path: raw.to_string(),
                name: reserved,
            });
        }

        // Reject trailing spaces or dots (Windows silently strips them, enabling bypasses).
        if segment.ends_with(' ') || segment.ends_with('.') {
            return Err(PathGuardError::TrailingDotOrSpace {
                path: raw.to_string(),
                segment: segment.to_string(),
            });
        }

        segments.push(segment.to_string());
    }

    Ok(segments)
}

/// Checks for NUL bytes and ASCII control characters (`0x00..=0x1F`).
fn check_control_chars(raw: &str) -> Result<(), PathGuardError> {
    if raw.contains('\0') {
        return Err(PathGuardError::InvalidCharacter {
            path: raw.to_string(),
            reason: "contains NUL byte",
        });
    }
    if raw.bytes().any(|b| b < 0x20) {
        return Err(PathGuardError::InvalidCharacter {
            path: raw.to_string(),
            reason: "contains ASCII control character",
        });
    }
    Ok(())
}

/// Returns `true` if `raw` begins with a Win32 device namespace (`\\.\`, `//./`, `\\?\`, `//?/`).
fn is_win32_device_namespace(raw: &str) -> bool {
    raw.starts_with(r"\\.\")
        || raw.starts_with("//./")
        || raw.starts_with(r"\\?\")
        || raw.starts_with("//?/")
        || raw.starts_with(r"\??\")
}

/// Returns `true` if `raw` begins with a Windows drive prefix (`C:\...`, `c:/...`, or drive-relative `C:foo`).
fn is_windows_drive_prefixed(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Detects Windows reserved device names, case-insensitively and ignoring extensions
/// and trailing spaces/dots (e.g., `con`, `CON.txt`, `nul .rs`, `COM1.tar.gz`, `LPT9...`).
fn detect_windows_reserved_name(segment: &str) -> Option<String> {
    // Strip trailing dots and spaces from the full segment first.
    let trimmed = segment.trim_end_matches([' ', '.']);
    if trimmed.is_empty() {
        return None;
    }

    // Take the base stem before the first dot, and strip trailing spaces on the stem
    // (Windows treats `CON .txt` as `CON`).
    let stem = trimmed.split('.').next().unwrap_or(trimmed).trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();

    let is_reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "CONIN$"
            | "CONOUT$"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
            // Windows kernel also treats superscript 1/2/3 (U+00B9, U+00B2, U+00B3) on COM/LPT as reserved.
            | "COM\u{00B9}"
            | "COM\u{00B2}"
            | "COM\u{00B3}"
            | "LPT\u{00B9}"
            | "LPT\u{00B2}"
            | "LPT\u{00B3}"
    );

    if is_reserved {
        Some(upper)
    } else {
        None
    }
}

/// Strips `root` from `raw` if `raw` begins with `root` at a directory boundary.
fn strip_root_prefix<'a>(raw: &'a str, root: &Path) -> Option<&'a str> {
    let root_str = root.to_str()?;
    let root_norm = strip_extended_prefix(root_str).trim_end_matches(['/', '\\']);
    let raw_norm = strip_extended_prefix(raw);

    if cfg!(windows) {
        let root_lower = root_norm.replace('/', "\\").to_lowercase();
        let raw_lower = raw_norm.replace('/', "\\").to_lowercase();
        if raw_lower == root_lower {
            return Some("");
        }
        if raw_lower.starts_with(&root_lower) {
            let rest = &raw_norm[root_norm.len()..];
            if rest.starts_with('\\') || rest.starts_with('/') {
                return Some(rest.trim_start_matches(['/', '\\']));
            }
        }
        None
    } else {
        if raw_norm == root_norm {
            return Some("");
        }
        if let Some(rest) = raw_norm.strip_prefix(root_norm) {
            if rest.starts_with('/') || rest.starts_with('\\') {
                return Some(rest.trim_start_matches(['/', '\\']));
            }
        }
        None
    }
}

/// Strips the Windows extended-length `\\?\` prefix if present.
fn strip_extended_prefix(s: &str) -> &str {
    s.strip_prefix(r"\\?\").unwrap_or(s)
}

/// Checks whether `candidate` is equal to or strictly inside `canonical_root`,
/// comparing path components safely (no string-prefix bugs like `proj` matching `proj2`).
fn is_within_root(canonical_root: &Path, candidate: &Path) -> bool {
    let root_comps: Vec<Component<'_>> = canonical_root.components().collect();
    let cand_comps: Vec<Component<'_>> = candidate.components().collect();

    if cand_comps.len() < root_comps.len() {
        return false;
    }

    for (r, c) in root_comps.iter().zip(cand_comps.iter()) {
        if cfg!(windows) {
            let r_s = r.as_os_str().to_string_lossy().to_lowercase();
            let c_s = c.as_os_str().to_string_lossy().to_lowercase();
            if r_s != c_s {
                return false;
            }
        } else if r != c {
            return false;
        }
    }

    true
}

/// Canonicalizes an existing path on disk.
///
/// On Windows, opens a handle and calls `GetFinalPathNameByHandleW` (`FILE_NAME_NORMALIZED | VOLUME_NAME_DOS`)
/// so all symlinks, directory junctions, subst drives, and 8.3 short names are resolved by the OS kernel.
/// On non-Windows platforms, delegates to `std::fs::canonicalize`.
#[cfg(windows)]
fn canonicalize_path(path: &Path) -> Result<PathBuf, PathGuardError> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFinalPathNameByHandleW, FILE_FLAG_BACKUP_SEMANTICS, FILE_NAME_NORMALIZED,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, VOLUME_NAME_DOS,
    };

    struct SafeHandle(HANDLE);
    impl Drop for SafeHandle {
        fn drop(&mut self) {
            // SAFETY: Handle was returned by CreateFileW and is valid (non-INVALID_HANDLE_VALUE).
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // Access = 0 (metadata/query only) + FILE_FLAG_BACKUP_SEMANTICS allows opening both files and directories
    // without requiring read data permission or failing on locked files.
    // SAFETY: `wide` is a valid NUL-terminated UTF-16 string.
    let raw_handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            ptr::null_mut(),
        )
    };

    if raw_handle == INVALID_HANDLE_VALUE {
        let err = io::Error::last_os_error();
        return Err(if err.kind() == io::ErrorKind::NotFound {
            PathGuardError::NotFound {
                path: path.to_path_buf(),
            }
        } else {
            PathGuardError::Io {
                path: path.to_path_buf(),
                source: err,
            }
        });
    }

    let handle = SafeHandle(raw_handle);
    let flags = FILE_NAME_NORMALIZED | VOLUME_NAME_DOS;

    // First call retrieves required buffer length in UTF-16 code units (including NUL terminator).
    // SAFETY: `handle.0` is a valid open file/directory handle.
    let required = unsafe { GetFinalPathNameByHandleW(handle.0, ptr::null_mut(), 0, flags) };
    if required == 0 {
        return Err(PathGuardError::Io {
            path: path.to_path_buf(),
            source: io::Error::last_os_error(),
        });
    }

    let mut buf = vec![0u16; required as usize];
    // SAFETY: `buf` has length `required` and is writable.
    let written = unsafe { GetFinalPathNameByHandleW(handle.0, buf.as_mut_ptr(), required, flags) };
    if written == 0 || written >= required {
        return Err(PathGuardError::Io {
            path: path.to_path_buf(),
            source: io::Error::last_os_error(),
        });
    }

    let os_string = OsString::from_wide(&buf[..written as usize]);
    Ok(PathBuf::from(os_string))
}

#[cfg(not(windows))]
fn canonicalize_path(path: &Path) -> Result<PathBuf, PathGuardError> {
    std::fs::canonicalize(path).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            PathGuardError::NotFound {
                path: path.to_path_buf(),
            }
        } else {
            PathGuardError::Io {
                path: path.to_path_buf(),
                source: e,
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn setup_workspace() -> (TempDir, PathGuard) {
        let dir = TempDir::new().expect("create temp dir");
        fs::create_dir_all(dir.path().join("src")).expect("create src");
        fs::write(dir.path().join("src/main.rs"), "fn main() {}\n").expect("write main.rs");
        let guard = PathGuard::new(dir.path()).expect("init PathGuard");
        (dir, guard)
    }

    // -------------------------------------------------------------------------
    // Valid paths
    // -------------------------------------------------------------------------

    #[test]
    fn allows_valid_relative_existing_and_new_paths() {
        let (_dir, guard) = setup_workspace();

        let existing = guard.resolve_existing("src/main.rs").unwrap();
        assert!(existing.ends_with(Path::new("src").join("main.rs")));

        let root_dot = guard.resolve_existing(".").unwrap();
        assert_eq!(root_dot, guard.root());

        let new_file = guard.resolve_for_write("src/nested/new_mod.rs").unwrap();
        assert!(new_file.starts_with(guard.root()));
        assert!(new_file.ends_with(Path::new("src").join("nested").join("new_mod.rs")));
    }

    #[test]
    fn allows_windows_backslash_separators_inside_root() {
        let (_dir, guard) = setup_workspace();

        let resolved = guard.resolve_existing(r"src\main.rs").unwrap();
        assert!(resolved.ends_with(Path::new("src").join("main.rs")));

        let new_file = guard.resolve_for_write(r"src\sub\file.ts").unwrap();
        assert!(new_file.starts_with(guard.root()));
    }

    #[test]
    fn allows_absolute_path_strictly_inside_root() {
        let (_dir, guard) = setup_workspace();
        let abs_inside = guard.root().join("src").join("main.rs");

        let resolved = guard.resolve_existing(&abs_inside).unwrap();
        assert_eq!(resolved, abs_inside);
    }

    #[test]
    fn allows_filenames_containing_reserved_words_as_substrings() {
        // `console.rs`, `config.toml`, `null_check.rs`, `com10.txt` are NOT reserved on Windows.
        for valid in [
            "console.rs",
            "config.toml",
            "null_check.rs",
            "com10.txt",
            "lpt0.log",
            "my_con.txt",
            ".gitignore",
            ".env.local",
        ] {
            assert!(
                validate_path_syntax(valid).is_ok(),
                "expected `{valid}` to be allowed"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Adversarial: Parent traversal (`..`)
    // -------------------------------------------------------------------------

    #[test]
    fn rejects_parent_traversal_variants() {
        let (_dir, guard) = setup_workspace();

        for attack in [
            "..",
            "../secret.txt",
            r"..\secret.txt",
            "src/../../etc/passwd",
            r"src\..\..\Windows\System32",
            "src/../src/main.rs", // Even normalized-within-root `..` is rejected unconditionally
            r"a/b\..\c",
        ] {
            let err = guard.resolve_for_write(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::ParentTraversal { .. }),
                "expected ParentTraversal for `{attack}`, got: {err:?}"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Adversarial: Absolute, UNC, drive-relative, and Win32 device escapes
    // -------------------------------------------------------------------------

    #[test]
    fn rejects_absolute_unc_drive_and_device_escapes() {
        let (_dir, guard) = setup_workspace();

        for attack in [
            r"C:\Windows\System32\cmd.exe",
            "c:/Users/Admin/Desktop/secret.txt",
            "C:relative_on_drive.txt", // Drive-relative Windows escape!
            r"D:foo\bar.txt",
            r"\\server\share\secret.txt",
            "//server/share/secret.txt",
            r"\\?\C:\Windows\System32",
            r"\\.\PhysicalDrive0",
            r"\\.\COM1",
            "//./NUL",
            r"\??\C:\Windows",
            r"\Windows\System32",
            "/etc/passwd",
            "/tmp/outside.txt",
        ] {
            let err = guard.resolve_for_write(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::AbsoluteEscape { .. }),
                "expected AbsoluteEscape for `{attack}`, got: {err:?}"
            );
        }
    }

    #[test]
    fn rejects_sibling_prefix_directory_escape() {
        // Ensure `/tmp/proj` does NOT allow `/tmp/proj2/secret.txt`.
        let parent = TempDir::new().unwrap();
        let proj = parent.path().join("proj");
        let proj2 = parent.path().join("proj2");
        fs::create_dir_all(&proj).unwrap();
        fs::create_dir_all(&proj2).unwrap();
        let secret = proj2.join("secret.txt");
        fs::write(&secret, "top secret").unwrap();

        let guard = PathGuard::new(&proj).unwrap();
        let err = guard.resolve_existing(&secret).unwrap_err();
        assert!(
            matches!(err, PathGuardError::AbsoluteEscape { .. }),
            "expected AbsoluteEscape for sibling prefix path, got: {err:?}"
        );
    }

    // -------------------------------------------------------------------------
    // Adversarial: NTFS Alternate Data Streams (`:`)
    // -------------------------------------------------------------------------

    #[test]
    fn rejects_ntfs_alternate_data_streams() {
        let (_dir, guard) = setup_workspace();

        for attack in [
            "file.txt:hidden",
            "file.txt::$DATA",
            "src/main.rs:Zone.Identifier",
            "src:stream/file.txt",
            ":hidden_root_stream",
            "foo/bar:baz:$DATA",
        ] {
            let err = guard.resolve_for_write(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::AlternateDataStream { .. }),
                "expected AlternateDataStream for `{attack}`, got: {err:?}"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Adversarial: Windows reserved device names
    // -------------------------------------------------------------------------

    #[test]
    fn rejects_windows_reserved_device_names() {
        let (_dir, guard) = setup_workspace();

        for attack in [
            "CON",
            "con",
            "Con.txt",
            "src/PRN",
            "src/prn.rs",
            "AUX",
            "aux.tar.gz",
            "NUL",
            "nul.json",
            "COM1",
            "com1.txt",
            "COM9",
            "LPT1",
            "lpt9.log",
            "CONIN$",
            "conout$.txt",
            "con .txt", // Trailing space on stem before extension
            "NUL...",   // Trailing dots
            "PRN ",     // Trailing space
            "src/COM\u{00B2}.txt",
            "src/LPT\u{00B3}",
        ] {
            let err = guard.resolve_for_write(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::ReservedDeviceName { .. }),
                "expected ReservedDeviceName for `{attack}`, got: {err:?}"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Adversarial: Trailing dots/spaces, empty paths, control chars, forbidden chars
    // -------------------------------------------------------------------------

    #[test]
    fn rejects_trailing_dots_and_spaces() {
        for attack in ["file.txt.", "file.txt ", "src/dir./file.rs", "src/dir /file.rs"] {
            let err = validate_path_syntax(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::TrailingDotOrSpace { .. }),
                "expected TrailingDotOrSpace for `{attack}`, got: {err:?}"
            );
        }
    }

    #[test]
    fn rejects_empty_nul_control_and_forbidden_chars() {
        assert!(matches!(
            validate_path_syntax(""),
            Err(PathGuardError::EmptyPath)
        ));

        for attack in [
            "src/main\0.rs",
            "src/bad\nname.rs",
            "src/bad\tname.rs",
            "src/bad<file>.rs",
            "src/bad|pipe.rs",
            "src/bad*glob.rs",
            "src/bad?query.rs",
            "src/bad\"quote.rs",
        ] {
            let err = validate_path_syntax(attack).unwrap_err();
            assert!(
                matches!(err, PathGuardError::InvalidCharacter { .. }),
                "expected InvalidCharacter for `{attack}`, got: {err:?}"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Adversarial: Symlink / Junction escapes & dangling symlinks
    // -------------------------------------------------------------------------

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escaping_project_root() {
        use std::os::unix::fs::symlink;

        let outside = TempDir::new().unwrap();
        let secret = outside.path().join("secret.txt");
        fs::write(&secret, "sensitive").unwrap();

        let (dir, guard) = setup_workspace();
        let escape_link = dir.path().join("src/escape_link");
        symlink(outside.path(), &escape_link).unwrap();

        // Reading through escaping symlink fails
        let err = guard
            .resolve_existing("src/escape_link/secret.txt")
            .unwrap_err();
        assert!(
            matches!(err, PathGuardError::OutsideRoot { .. }),
            "expected OutsideRoot for escaping symlink read, got: {err:?}"
        );

        // Writing a brand new file through escaping directory symlink fails
        let err = guard
            .resolve_for_write("src/escape_link/new_pwn.txt")
            .unwrap_err();
        assert!(
            matches!(err, PathGuardError::OutsideRoot { .. }),
            "expected OutsideRoot for escaping symlink write, got: {err:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_dangling_symlink_pointing_outside_root() {
        use std::os::unix::fs::symlink;

        let outside = TempDir::new().unwrap();
        let nonexistent_outside = outside.path().join("will_be_created.txt");

        let (dir, guard) = setup_workspace();
        let dangling = dir.path().join("src/dangling.txt");
        symlink(&nonexistent_outside, &dangling).unwrap();

        let err = guard.resolve_for_write("src/dangling.txt").unwrap_err();
        assert!(
            matches!(err, PathGuardError::DanglingSymlink { .. }),
            "expected DanglingSymlink, got: {err:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn allows_internal_symlink_staying_within_root() {
        use std::os::unix::fs::symlink;

        let (dir, guard) = setup_workspace();
        let internal_link = dir.path().join("src/alias_main.rs");
        symlink(dir.path().join("src/main.rs"), &internal_link).unwrap();

        let resolved = guard.resolve_existing("src/alias_main.rs").unwrap();
        assert_eq!(resolved, guard.root().join("src/main.rs"));
    }
}
