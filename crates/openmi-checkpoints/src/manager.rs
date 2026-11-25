//! High-level checkpoint manager, `BeforeWriteHook` run guard, diffing, and
//! Per-File / Whole-Run Undo.

use crate::diff::{compute_file_diff, FileDiff, RunDiff};
use crate::git_store::{
    is_git_repo, read_file_from_checkpoint_ref, update_checkpoint_tree_ref, write_blob,
};
use crate::local_store::{project_id_for_root, LocalObjectStore};
use crate::CheckpointError;
use openmi_core::types::BeforeWriteHook;
use openmi_platform::fs_atomic::{atomic_write_bytes, openmi_local_data_dir};
use openmi_platform::paths::PathGuard;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

/// Storage backend chosen automatically based on whether the project folder is a Git repo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointBackendKind {
    GitHiddenRef,
    LocalObjectStore,
}

impl CheckpointBackendKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::GitHiddenRef => "git_hidden_ref",
            Self::LocalObjectStore => "local_object_store",
        }
    }
}

/// Recorded pre-run state for a single file touched during a run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSnapshotEntry {
    pub rel_path: String,
    pub existed_before: bool,
    /// Git blob OID (in `GitHiddenRef` mode) or SHA-256 hash (in `LocalObjectStore` mode).
    pub object_id: Option<String>,
    pub pre_run_size: Option<u64>,
    pub undone: bool,
}

/// Persisted manifest for one checkpointed agent run (stored locally under `%LOCALAPPDATA%\Openmi`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunManifest {
    pub run_id: String,
    pub project_id: String,
    pub project_root: String,
    pub backend: CheckpointBackendKind,
    pub git_ref: Option<String>,
    pub git_tree_oid: Option<String>,
    pub created_at_epoch_ms: u64,
    pub files: BTreeMap<String, FileSnapshotEntry>,
}

/// Summary metadata for listing historical runs in the Workbench Undo UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunSummary {
    pub run_id: String,
    pub backend: CheckpointBackendKind,
    pub git_ref: Option<String>,
    pub created_at_epoch_ms: u64,
    pub file_count: usize,
    pub files: Vec<String>,
}

/// Action performed when undoing a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UndoAction {
    RestoredBytes,
    DeletedNewFile,
    AlreadyMissing,
}

/// Outcome of undoing a single file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoResult {
    pub rel_path: String,
    pub action: UndoAction,
}

/// Manages pre-run checkpoints, diffs, and per-file / whole-run Undo for one project root.
#[derive(Debug, Clone)]
pub struct CheckpointManager {
    path_guard: Arc<PathGuard>,
    project_id: String,
    project_data_dir: PathBuf,
    local_store: LocalObjectStore,
}

impl CheckpointManager {
    /// Creates a [`CheckpointManager`] storing local metadata/objects under `%LOCALAPPDATA%\Openmi\projects\<id>`.
    pub fn new(path_guard: Arc<PathGuard>) -> Self {
        Self::with_data_root(path_guard, openmi_local_data_dir())
    }

    /// Creates a [`CheckpointManager`] with an explicit local data directory (useful for tests).
    pub fn with_data_root(path_guard: Arc<PathGuard>, data_root: PathBuf) -> Self {
        let project_id = project_id_for_root(path_guard.root());
        let project_data_dir = data_root.join("projects").join(&project_id);
        let local_store = LocalObjectStore::new(&project_data_dir);
        Self {
            path_guard,
            project_id,
            project_data_dir,
            local_store,
        }
    }

    pub fn project_id(&self) -> &str {
        &self.project_id
    }

    pub fn project_data_dir(&self) -> &Path {
        &self.project_data_dir
    }

    pub fn objects_dir(&self) -> &Path {
        self.local_store.objects_dir()
    }

    fn runs_dir(&self) -> PathBuf {
        self.project_data_dir.join("runs")
    }

    fn manifest_path(&self, run_id: &str) -> PathBuf {
        self.runs_dir().join(format!("{run_id}.json"))
    }

    /// Starts a new checkpointed run and returns a [`RunCheckpointHandle`] that implements
    /// [`openmi_core::types::BeforeWriteHook`].
    pub fn begin_run(&self, run_id: Option<String>) -> Arc<RunCheckpointHandle> {
        let run_id = run_id.unwrap_or_else(|| format!("run-{}", Uuid::new_v4().simple()));
        let backend = if is_git_repo(self.path_guard.root()) {
            CheckpointBackendKind::GitHiddenRef
        } else {
            CheckpointBackendKind::LocalObjectStore
        };

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let manifest = RunManifest {
            run_id,
            project_id: self.project_id.clone(),
            project_root: self.path_guard.root().to_string_lossy().into_owned(),
            backend,
            git_ref: None,
            git_tree_oid: None,
            created_at_epoch_ms: now_ms,
            files: BTreeMap::new(),
        };

        Arc::new(RunCheckpointHandle {
            manager: self.clone(),
            manifest: Mutex::new(manifest),
        })
    }

    /// Loads a persisted run manifest from local disk.
    pub fn get_manifest(&self, run_id: &str) -> Result<RunManifest, CheckpointError> {
        let path = self.manifest_path(run_id);
        let bytes = std::fs::read(&path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                CheckpointError::RunNotFound(run_id.to_string())
            } else {
                CheckpointError::Io { path, source: e }
            }
        })?;
        serde_json::from_slice(&bytes).map_err(|e| CheckpointError::Serialization(e.to_string()))
    }

    fn save_manifest(&self, manifest: &RunManifest) -> Result<(), CheckpointError> {
        let path = self.manifest_path(&manifest.run_id);
        let bytes = serde_json::to_vec_pretty(manifest)
            .map_err(|e| CheckpointError::Serialization(e.to_string()))?;
        atomic_write_bytes(&path, &bytes)?;
        Ok(())
    }

    /// Lists all checkpointed runs for this project, sorted newest-first.
    pub fn list_runs(&self) -> Result<Vec<RunSummary>, CheckpointError> {
        let dir = self.runs_dir();
        if !dir.exists() {
            return Ok(Vec::new());
        }

        let mut runs = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(|e| CheckpointError::Io {
            path: dir.clone(),
            source: e,
        })? {
            let entry = entry.map_err(|e| CheckpointError::Io {
                path: dir.clone(),
                source: e,
            })?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(manifest) = serde_json::from_slice::<RunManifest>(&bytes) {
                    runs.push(RunSummary {
                        run_id: manifest.run_id,
                        backend: manifest.backend,
                        git_ref: manifest.git_ref,
                        created_at_epoch_ms: manifest.created_at_epoch_ms,
                        file_count: manifest.files.len(),
                        files: manifest.files.keys().cloned().collect(),
                    });
                }
            }
        }

        runs.sort_by(|a, b| b.created_at_epoch_ms.cmp(&a.created_at_epoch_ms));
        Ok(runs)
    }

    /// Computes unified diffs (using `similar`) for every file touched in `run_id`,
    /// comparing exact pre-run checkpoint bytes against the current bytes on disk.
    pub fn diff_run(&self, run_id: &str) -> Result<RunDiff, CheckpointError> {
        let manifest = self.get_manifest(run_id)?;
        let mut files: Vec<FileDiff> = Vec::with_capacity(manifest.files.len());
        let mut total_additions = 0usize;
        let mut total_deletions = 0usize;

        for entry in manifest.files.values() {
            let before_bytes = if entry.existed_before {
                Some(self.load_pre_run_bytes(&manifest, entry)?)
            } else {
                None
            };

            let current_path = self.path_guard.resolve_for_write(&entry.rel_path)?;
            let after_bytes = if current_path.exists() {
                Some(std::fs::read(&current_path).map_err(|e| CheckpointError::Io {
                    path: current_path.clone(),
                    source: e,
                })?)
            } else {
                None
            };

            let file_diff = compute_file_diff(
                &entry.rel_path,
                before_bytes.as_deref(),
                after_bytes.as_deref(),
            );
            total_additions += file_diff.additions;
            total_deletions += file_diff.deletions;
            files.push(file_diff);
        }

        Ok(RunDiff {
            run_id: manifest.run_id,
            backend: manifest.backend.as_str().to_string(),
            git_ref: manifest.git_ref,
            total_additions,
            total_deletions,
            files,
        })
    }

    /// **Per-File Undo**: restores exact pre-run bytes for a single file from `run_id`
    /// (or removes the file if it was newly created during the run).
    pub fn undo_file(&self, run_id: &str, rel_path: &str) -> Result<UndoResult, CheckpointError> {
        let norm_rel = normalize_rel_path(rel_path);
        let mut manifest = self.get_manifest(run_id)?;
        let entry = manifest
            .files
            .get(&norm_rel)
            .cloned()
            .ok_or_else(|| CheckpointError::FileNotInRun {
                run_id: run_id.to_string(),
                rel_path: norm_rel.clone(),
            })?;

        let result = self.restore_single_entry(&manifest, &entry)?;
        if let Some(slot) = manifest.files.get_mut(&norm_rel) {
            slot.undone = true;
        }
        self.save_manifest(&manifest)?;
        Ok(result)
    }

    /// **Undo Entire Run**: restores exact pre-run bytes for every file touched in `run_id`
    /// (and removes all files newly created during `run_id`).
    pub fn undo_run(&self, run_id: &str) -> Result<Vec<UndoResult>, CheckpointError> {
        let mut manifest = self.get_manifest(run_id)?;
        let entries: Vec<FileSnapshotEntry> = manifest.files.values().cloned().collect();
        let mut results = Vec::with_capacity(entries.len());

        for entry in &entries {
            let res = self.restore_single_entry(&manifest, entry)?;
            if let Some(slot) = manifest.files.get_mut(&entry.rel_path) {
                slot.undone = true;
            }
            results.push(res);
        }

        self.save_manifest(&manifest)?;
        Ok(results)
    }

    fn load_pre_run_bytes(
        &self,
        manifest: &RunManifest,
        entry: &FileSnapshotEntry,
    ) -> Result<Vec<u8>, CheckpointError> {
        match manifest.backend {
            CheckpointBackendKind::GitHiddenRef => read_file_from_checkpoint_ref(
                self.path_guard.root(),
                &manifest.run_id,
                &entry.rel_path,
            ),
            CheckpointBackendKind::LocalObjectStore => {
                let hash = entry
                    .object_id
                    .as_deref()
                    .ok_or_else(|| CheckpointError::InvalidObjectId("missing object_id".into()))?;
                self.local_store.get_object(hash)
            }
        }
    }

    fn restore_single_entry(
        &self,
        manifest: &RunManifest,
        entry: &FileSnapshotEntry,
    ) -> Result<UndoResult, CheckpointError> {
        let abs_target = self.path_guard.resolve_for_write(&entry.rel_path)?;

        if entry.existed_before {
            let pre_bytes = self.load_pre_run_bytes(manifest, entry)?;
            atomic_write_bytes(&abs_target, &pre_bytes)?;
            Ok(UndoResult {
                rel_path: entry.rel_path.clone(),
                action: UndoAction::RestoredBytes,
            })
        } else if abs_target.exists() {
            std::fs::remove_file(&abs_target).map_err(|e| CheckpointError::Io {
                path: abs_target,
                source: e,
            })?;
            Ok(UndoResult {
                rel_path: entry.rel_path.clone(),
                action: UndoAction::DeletedNewFile,
            })
        } else {
            Ok(UndoResult {
                rel_path: entry.rel_path.clone(),
                action: UndoAction::AlreadyMissing,
            })
        }
    }
}

/// Active handle for a single agent run; implements [`BeforeWriteHook`] so every
/// `write_file`, `edit_file`, and `delete_file` snapshots pre-run bytes before modifying disk.
pub struct RunCheckpointHandle {
    manager: CheckpointManager,
    manifest: Mutex<RunManifest>,
}

impl RunCheckpointHandle {
    pub fn run_id(&self) -> String {
        self.manifest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .run_id
            .clone()
    }

    pub fn backend(&self) -> CheckpointBackendKind {
        self.manifest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .backend
    }

    /// Captures the pre-run bytes of `canonical_path` if it has not yet been recorded in this run.
    pub fn record_before_write(&self, canonical_path: &Path) -> Result<(), CheckpointError> {
        let rel = canonical_path
            .strip_prefix(self.manager.path_guard.root())
            .map_err(|_| CheckpointError::OutsideProjectRoot(canonical_path.to_path_buf()))?;
        let rel_path = normalize_rel_path(&rel.to_string_lossy());

        let mut manifest = self.manifest.lock().unwrap_or_else(|e| e.into_inner());
        // First-write-wins: preserve the exact pre-run state even if edited multiple times.
        if manifest.files.contains_key(&rel_path) {
            return Ok(());
        }

        let existed_before = canonical_path.exists() && canonical_path.is_file();
        let (object_id, pre_run_size) = if existed_before {
            let bytes = std::fs::read(canonical_path).map_err(|e| CheckpointError::Io {
                path: canonical_path.to_path_buf(),
                source: e,
            })?;
            let size = bytes.len() as u64;
            let oid = match manifest.backend {
                CheckpointBackendKind::GitHiddenRef => {
                    write_blob(self.manager.path_guard.root(), &bytes)?
                }
                CheckpointBackendKind::LocalObjectStore => {
                    self.manager.local_store.put_object(&bytes)?
                }
            };
            (Some(oid), Some(size))
        } else {
            (None, None)
        };

        manifest.files.insert(
            rel_path.clone(),
            FileSnapshotEntry {
                rel_path,
                existed_before,
                object_id,
                pre_run_size,
                undone: false,
            },
        );

        // In Git mode, update the hidden tree ref `refs/openmi/checkpoints/<run-id>` immediately.
        if manifest.backend == CheckpointBackendKind::GitHiddenRef {
            let mut tree_entries = BTreeMap::new();
            for (path, entry) in &manifest.files {
                if let Some(oid) = &entry.object_id {
                    tree_entries.insert(path.clone(), oid.clone());
                }
            }
            if !tree_entries.is_empty() {
                let (ref_name, tree_oid) = update_checkpoint_tree_ref(
                    self.manager.path_guard.root(),
                    &manifest.run_id,
                    &tree_entries,
                )?;
                manifest.git_ref = Some(ref_name);
                manifest.git_tree_oid = Some(tree_oid);
            }
        }

        self.manager.save_manifest(&manifest)?;
        Ok(())
    }

    /// Returns a snapshot of the current [`RunManifest`].
    pub fn snapshot_manifest(&self) -> RunManifest {
        self.manifest
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

impl BeforeWriteHook for RunCheckpointHandle {
    fn on_before_write(&self, canonical_path: &PathBuf) {
        if let Err(err) = self.record_before_write(canonical_path) {
            tracing::error!(
                "checkpoint capture failed for `{}`: {err}",
                canonical_path.display()
            );
        }
    }
}

fn normalize_rel_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}
