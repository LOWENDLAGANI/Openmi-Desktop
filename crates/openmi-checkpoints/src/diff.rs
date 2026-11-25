//! Unified diff calculation powered by `similar`.

use openmi_platform::fs_atomic::decode_text;
use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};
use std::path::Path;

/// High-level change status of a file compared against its pre-run checkpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffStatus {
    Modified,
    Created,
    Deleted,
    Unchanged,
}

/// Diff details for a single file touched during an agent run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiff {
    pub rel_path: String,
    pub status: DiffStatus,
    pub additions: usize,
    pub deletions: usize,
    pub unified_diff: String,
    pub is_binary: bool,
}

/// Aggregated diff across all files touched in a single checkpointed run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunDiff {
    pub run_id: String,
    pub backend: String,
    pub git_ref: Option<String>,
    pub total_additions: usize,
    pub total_deletions: usize,
    pub files: Vec<FileDiff>,
}

/// Computes a unified diff and addition/deletion statistics between `before` (pre-run checkpoint)
/// and `after` (current file bytes on disk).
pub fn compute_file_diff(
    rel_path: &str,
    before: Option<&[u8]>,
    after: Option<&[u8]>,
) -> FileDiff {
    let status = match (before, after) {
        (None, Some(_)) => DiffStatus::Created,
        (Some(_), None) => DiffStatus::Deleted,
        (None, None) => DiffStatus::Unchanged,
        (Some(b), Some(a)) if b == a => DiffStatus::Unchanged,
        (Some(_), Some(_)) => DiffStatus::Modified,
    };

    if status == DiffStatus::Unchanged {
        return FileDiff {
            rel_path: rel_path.to_string(),
            status,
            additions: 0,
            deletions: 0,
            unified_diff: String::new(),
            is_binary: false,
        };
    }

    let path_hint = Path::new(rel_path);
    let before_decoded = match before {
        Some(bytes) => decode_text(bytes, path_hint).ok().map(|(s, _)| s),
        None => Some(String::new()),
    };
    let after_decoded = match after {
        Some(bytes) => decode_text(bytes, path_hint).ok().map(|(s, _)| s),
        None => Some(String::new()),
    };

    let (Some(old_text), Some(new_text)) = (before_decoded, after_decoded) else {
        return FileDiff {
            rel_path: rel_path.to_string(),
            status,
            additions: 0,
            deletions: 0,
            unified_diff: format!("Binary file `{rel_path}` changed"),
            is_binary: true,
        };
    };

    let diff = TextDiff::from_lines(&old_text, &new_text);

    let mut additions = 0usize;
    let mut deletions = 0usize;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => additions += 1,
            ChangeTag::Delete => deletions += 1,
            ChangeTag::Equal => {}
        }
    }

    let old_header = if before.is_some() {
        format!("a/{rel_path}")
    } else {
        "/dev/null".to_string()
    };
    let new_header = if after.is_some() {
        format!("b/{rel_path}")
    } else {
        "/dev/null".to_string()
    };

    let unified_diff = diff
        .unified_diff()
        .context_radius(3)
        .header(&old_header, &new_header)
        .to_string();

    FileDiff {
        rel_path: rel_path.to_string(),
        status,
        additions,
        deletions,
        unified_diff,
        is_binary: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_unified_diff_counts_for_modified_created_and_deleted_files() {
        let modified = compute_file_diff(
            "src/lib.rs",
            Some(b"fn a() {}\nfn b() {}\n"),
            Some(b"fn a() {}\nfn b_new() {}\nfn c() {}\n"),
        );
        assert_eq!(modified.status, DiffStatus::Modified);
        assert_eq!(modified.additions, 2);
        assert_eq!(modified.deletions, 1);
        assert!(modified.unified_diff.contains("-fn b() {}"));
        assert!(modified.unified_diff.contains("+fn b_new() {}"));

        let created = compute_file_diff("new.txt", None, Some(b"hello\nworld\n"));
        assert_eq!(created.status, DiffStatus::Created);
        assert_eq!(created.additions, 2);
        assert_eq!(created.deletions, 0);

        let deleted = compute_file_diff("old.txt", Some(b"bye\n"), None);
        assert_eq!(deleted.status, DiffStatus::Deleted);
        assert_eq!(deleted.additions, 0);
        assert_eq!(deleted.deletions, 1);

        let binary = compute_file_diff("icon.bin", Some(&[0xFF, 0x00, 0xFE]), Some(&[0x01, 0xFF]));
        assert!(binary.is_binary);
    }
}
