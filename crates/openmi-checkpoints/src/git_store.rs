//! Git hidden-ref checkpoint backend (`refs/openmi/checkpoints/<run-id>`).
//!
//! Creates Git blob + hierarchical tree objects directly in the repository ODB and
//! points `refs/openmi/checkpoints/<run-id>` at the resulting tree OID without ever
//! touching `HEAD`, branches, or the staging index.

use crate::CheckpointError;
use git2::{FileMode, Oid, Repository};
use std::collections::BTreeMap;
use std::path::Path;

/// Prefix for all hidden Openmi checkpoint refs inside a Git repository.
pub const CHECKPOINT_REF_PREFIX: &str = "refs/openmi/checkpoints/";

/// Returns the hidden ref name for `run_id`.
pub fn checkpoint_ref_name(run_id: &str) -> String {
    format!("{CHECKPOINT_REF_PREFIX}{run_id}")
}

/// Returns `true` if `project_root` is directly a Git repository (has its own `.git`).
pub fn is_git_repo(project_root: &Path) -> bool {
    Repository::open(project_root).is_ok()
}

/// Tree node used to recursively construct a nested Git tree from relative paths.
#[derive(Default)]
struct DirNode {
    files: BTreeMap<String, Oid>,
    dirs: BTreeMap<String, DirNode>,
}

impl DirNode {
    fn insert(&mut self, parts: &[&str], blob_oid: Oid) {
        match parts {
            [] => {}
            [file] => {
                self.files.insert((*file).to_string(), blob_oid);
            }
            [dir, rest @ ..] => {
                self.dirs
                    .entry((*dir).to_string())
                    .or_default()
                    .insert(rest, blob_oid);
            }
        }
    }

    fn write_tree(&self, repo: &Repository) -> Result<Oid, git2::Error> {
        let mut builder = repo.treebuilder(None)?;
        for (name, oid) in &self.files {
            builder.insert(name, *oid, FileMode::Blob.into())?;
        }
        for (dir_name, child) in &self.dirs {
            let child_tree_oid = child.write_tree(repo)?;
            builder.insert(dir_name, child_tree_oid, FileMode::Tree.into())?;
        }
        builder.write()
    }
}

/// Writes a single file's raw pre-run bytes into Git's ODB as a blob and returns its OID hex.
pub fn write_blob(project_root: &Path, bytes: &[u8]) -> Result<String, CheckpointError> {
    let repo = Repository::open(project_root)?;
    let oid = repo.blob(bytes)?;
    Ok(oid.to_string())
}

/// Builds a Git tree containing all `rel_path -> blob_oid_hex` entries and updates
/// `refs/openmi/checkpoints/<run-id>` without touching `HEAD`, branches, or the staging index.
///
/// Returns `(ref_name, tree_oid_hex)`.
pub fn update_checkpoint_tree_ref(
    project_root: &Path,
    run_id: &str,
    rel_path_to_blob_oid: &BTreeMap<String, String>,
) -> Result<(String, String), CheckpointError> {
    let repo = Repository::open(project_root)?;

    let mut root_node = DirNode::default();
    for (rel_path, oid_hex) in rel_path_to_blob_oid {
        let oid = Oid::from_str(oid_hex)
            .map_err(|e| CheckpointError::InvalidObjectId(format!("{oid_hex}: {e}")))?;
        let parts: Vec<&str> = rel_path
            .split('/')
            .filter(|s| !s.is_empty())
            .collect();
        root_node.insert(&parts, oid);
    }

    let tree_oid = root_node.write_tree(&repo)?;
    let ref_name = checkpoint_ref_name(run_id);

    // Force-update only the hidden checkpoint ref; HEAD, branches, and index are untouched.
    repo.reference(&ref_name, tree_oid, true, "openmi pre-run checkpoint")?;

    Ok((ref_name, tree_oid.to_string()))
}

/// Reads the exact pre-run bytes of `rel_path` from `refs/openmi/checkpoints/<run-id>`.
pub fn read_file_from_checkpoint_ref(
    project_root: &Path,
    run_id: &str,
    rel_path: &str,
) -> Result<Vec<u8>, CheckpointError> {
    let repo = Repository::open(project_root)?;
    let ref_name = checkpoint_ref_name(run_id);
    let reference = repo.find_reference(&ref_name)?;
    let tree = reference.peel_to_tree()?;
    let entry = tree.get_path(Path::new(rel_path))?;
    let blob = repo.find_blob(entry.id())?;
    Ok(blob.content().to_vec())
}
