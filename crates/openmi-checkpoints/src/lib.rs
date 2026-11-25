//! `openmi-checkpoints`: Automatic pre-run snapshots (Git hidden refs via `git2` +
//! non-Git local object store under `%LOCALAPPDATA%\Openmi\projects\<id>\objects`),
//! unified diffing (`similar`), and one-click Per-File & Whole-Run Undo.

pub mod diff;
pub mod git_store;
pub mod local_store;
pub mod manager;

use openmi_platform::fs_atomic::AtomicFsError;
use openmi_platform::paths::PathGuardError;
use std::path::PathBuf;
use thiserror::Error;

/// Errors returned by checkpoint capture, diffing, or Undo operations.
#[derive(Debug, Error)]
pub enum CheckpointError {
    #[error("path `{0}` is outside the project root")]
    OutsideProjectRoot(PathBuf),

    #[error("path guard error: {0}")]
    PathGuard(#[from] PathGuardError),

    #[error("atomic filesystem error: {0}")]
    AtomicFs(#[from] AtomicFsError),

    #[error("git2 error: {0}")]
    Git(#[from] git2::Error),

    #[error("invalid checkpoint object id: {0}")]
    InvalidObjectId(String),

    #[error("checkpoint run `{0}` not found")]
    RunNotFound(String),

    #[error("file `{rel_path}` was not recorded in run `{run_id}`")]
    FileNotInRun { run_id: String, rel_path: String },

    #[error("serialization error: {0}")]
    Serialization(String),

    #[error("I/O error on `{path}`: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

#[cfg(test)]
mod tests {
    use crate::diff::DiffStatus;
    use crate::git_store::checkpoint_ref_name;
    use crate::manager::{CheckpointBackendKind, CheckpointManager, UndoAction};
    use git2::{Repository, Signature};
    use openmi_core::agent::{AgentConfig, AgentSession};
    use openmi_core::sse::{ChatRequest, LlmClient, LlmError};
    use openmi_core::types::{
        AutoApproveHandler, PermissionMode, ToolCall, TurnResponse, TurnStopReason,
    };
    use openmi_platform::fs_atomic::{
        atomic_write_text_with_format, LineEnding, TextEncoding, TextFormat,
    };
    use openmi_platform::paths::PathGuard;
    use serde_json::json;
    use std::collections::VecDeque;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use tempfile::TempDir;
    use tokio_util::sync::CancellationToken;

    fn init_git_repo_with_commit(dir: &Path) -> Repository {
        let repo = Repository::init(dir).expect("git init");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let fmt = TextFormat {
            encoding: TextEncoding::Utf8Bom,
            line_ending: LineEnding::Crlf,
        };
        atomic_write_text_with_format(&dir.join("src/main.rs"), "fn main() {\n    println!(\"v1\");\n}\n", fmt)
            .unwrap();
        std::fs::write(dir.join("staged.txt"), "staged_v1\n").unwrap();

        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("src/main.rs")).unwrap();
            index.add_path(Path::new("staged.txt")).unwrap();
            index.write().unwrap();

            let tree_id = index.write_tree().unwrap();
            let tree = repo.find_tree(tree_id).unwrap();
            let sig = Signature::now("Openmi Test", "test@openmi.app").unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "initial commit", &tree, &[])
                .unwrap();

            // Also stage an uncommitted change to prove Openmi never touches the staging index!
            std::fs::write(dir.join("staged.txt"), "staged_v2_uncommitted\n").unwrap();
            index.add_path(Path::new("staged.txt")).unwrap();
            index.write().unwrap();
        }

        repo
    }

    #[test]
    fn git_hidden_ref_checkpoint_preserves_head_branches_index_and_supports_undo() {
        let repo_dir = TempDir::new().unwrap();
        let data_dir = TempDir::new().unwrap();
        let repo = init_git_repo_with_commit(repo_dir.path());

        let head_before = repo.head().unwrap().target().unwrap();
        let index_tree_before = repo.index().unwrap().write_tree().unwrap();
        let main_path = repo_dir.path().join("src/main.rs");
        let original_raw_bytes = std::fs::read(&main_path).unwrap();
        assert!(original_raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));

        let guard = Arc::new(PathGuard::new(repo_dir.path()).unwrap());
        let mgr = CheckpointManager::with_data_root(Arc::clone(&guard), data_dir.path().to_path_buf());
        let run = mgr.begin_run(Some("run_git_1".into()));
        assert_eq!(run.backend(), CheckpointBackendKind::GitHiddenRef);

        // Simulate modifying existing file twice, creating a new file, and deleting an existing file
        let canon_main = guard.resolve_existing("src/main.rs").unwrap();
        let canon_new = guard.resolve_for_write("src/added.rs").unwrap();
        let canon_staged = guard.resolve_existing("staged.txt").unwrap();

        run.record_before_write(&canon_main).unwrap();
        std::fs::write(&canon_main, "edit 1\n").unwrap();
        // Second edit in the same run must NOT overwrite pre-run checkpoint bytes!
        run.record_before_write(&canon_main).unwrap();
        std::fs::write(&canon_main, "fn main() {\n    println!(\"v2\");\n}\n").unwrap();

        run.record_before_write(&canon_new).unwrap();
        std::fs::write(&canon_new, "pub fn added() {}\n").unwrap();

        run.record_before_write(&canon_staged).unwrap();
        std::fs::remove_file(&canon_staged).unwrap();

        // Verify hidden Git ref exists and points to a valid tree containing pre-run files
        let ref_name = checkpoint_ref_name("run_git_1");
        let git_ref = repo.find_reference(&ref_name).expect("hidden checkpoint ref must exist");
        let tree = git_ref.peel_to_tree().expect("ref must peel to tree");
        assert!(tree.get_path(Path::new("src/main.rs")).is_ok());

        // Verify HEAD, branches, and staging index were NEVER modified
        assert_eq!(repo.head().unwrap().target().unwrap(), head_before);
        assert_eq!(repo.index().unwrap().write_tree().unwrap(), index_tree_before);

        // Verify diff_run output
        let diff = mgr.diff_run("run_git_1").unwrap();
        assert_eq!(diff.files.len(), 3);
        assert!(diff.files.iter().any(|f| f.rel_path == "src/main.rs" && f.status == DiffStatus::Modified));
        assert!(diff.files.iter().any(|f| f.rel_path == "src/added.rs" && f.status == DiffStatus::Created));
        assert!(diff.files.iter().any(|f| f.rel_path == "staged.txt" && f.status == DiffStatus::Deleted));

        // Per-file Undo on `src/main.rs` restores EXACT pre-run UTF-8 BOM + CRLF bytes
        let single_undo = mgr.undo_file("run_git_1", "src/main.rs").unwrap();
        assert_eq!(single_undo.action, UndoAction::RestoredBytes);
        assert_eq!(std::fs::read(&canon_main).unwrap(), original_raw_bytes);
        assert!(canon_new.exists()); // other files untouched by per-file undo

        // Undo Entire Run restores deleted file and removes newly created file
        let full_undo = mgr.undo_run("run_git_1").unwrap();
        assert_eq!(full_undo.len(), 3);
        assert!(!canon_new.exists());
        assert_eq!(
            std::fs::read_to_string(&canon_staged).unwrap(),
            "staged_v2_uncommitted\n"
        );
        assert_eq!(std::fs::read(&canon_main).unwrap(), original_raw_bytes);
    }

    #[test]
    fn non_git_local_object_store_persists_objects_and_supports_undo() {
        let proj_dir = TempDir::new().unwrap();
        let data_dir = TempDir::new().unwrap();

        let file_a = proj_dir.path().join("notes.txt");
        std::fs::write(&file_a, "original line 1\noriginal line 2\n").unwrap();

        let guard = Arc::new(PathGuard::new(proj_dir.path()).unwrap());
        let mgr = CheckpointManager::with_data_root(Arc::clone(&guard), data_dir.path().to_path_buf());
        let run = mgr.begin_run(Some("run_local_1".into()));
        assert_eq!(run.backend(), CheckpointBackendKind::LocalObjectStore);

        let canon_a = guard.resolve_existing("notes.txt").unwrap();
        let canon_b = guard.resolve_for_write("created.txt").unwrap();

        run.record_before_write(&canon_a).unwrap();
        std::fs::write(&canon_a, "changed line 1\noriginal line 2\n").unwrap();

        run.record_before_write(&canon_b).unwrap();
        std::fs::write(&canon_b, "brand new\n").unwrap();

        // Verify objects directory exists under `<data_root>/projects/<id>/objects`
        assert!(mgr.objects_dir().exists());
        let object_count = std::fs::read_dir(mgr.objects_dir()).unwrap().count();
        assert_eq!(object_count, 1);

        let runs = mgr.list_runs().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].run_id, "run_local_1");

        // Whole-run Undo restores `notes.txt` and removes `created.txt`
        mgr.undo_run("run_local_1").unwrap();
        assert_eq!(
            std::fs::read_to_string(&canon_a).unwrap(),
            "original line 1\noriginal line 2\n"
        );
        assert!(!canon_b.exists());
    }

    struct ScriptedLlm {
        turns: Mutex<VecDeque<TurnResponse>>,
    }

    #[async_trait::async_trait]
    impl LlmClient for ScriptedLlm {
        async fn stream_completion(
            &self,
            _request: ChatRequest,
            _on_text_delta: &(dyn Fn(String) + Send + Sync),
            _cancel: CancellationToken,
        ) -> Result<TurnResponse, LlmError> {
            Ok(self
                .turns
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| TurnResponse {
                    content: "done".into(),
                    tool_calls: Vec::new(),
                    finish_reason: Some("stop".into()),
                }))
        }
    }

    #[tokio::test]
    async fn agent_session_before_write_hook_enables_one_click_undo() {
        let proj_dir = TempDir::new().unwrap();
        let data_dir = TempDir::new().unwrap();
        std::fs::write(proj_dir.path().join("config.toml"), "mode = \"dev\"\n").unwrap();

        let llm = Arc::new(ScriptedLlm {
            turns: Mutex::new(VecDeque::from([
                TurnResponse {
                    content: String::new(),
                    tool_calls: vec![
                        ToolCall::new(
                            "c1",
                            "edit_file",
                            json!({
                                "path": "config.toml",
                                "old_text": "mode = \"dev\"",
                                "new_text": "mode = \"prod\""
                            })
                            .to_string(),
                        ),
                        ToolCall::new(
                            "c2",
                            "write_file",
                            json!({ "path": "extra.md", "content": "hello\n" }).to_string(),
                        ),
                    ],
                    finish_reason: Some("tool_calls".into()),
                },
                TurnResponse {
                    content: "Updated config and added extra.md.".into(),
                    tool_calls: Vec::new(),
                    finish_reason: Some("stop".into()),
                },
            ])),
        });

        let mut session = AgentSession::new(
            proj_dir.path(),
            AgentConfig::new("deepseek-chat", PermissionMode::FullAccess),
            llm,
            Arc::new(AutoApproveHandler),
        )
        .unwrap();

        let mgr = CheckpointManager::with_data_root(
            session.path_guard(),
            data_dir.path().to_path_buf(),
        );
        let run_handle = mgr.begin_run(None);
        let run_id = run_handle.run_id();
        session.set_before_write_hook(run_handle);

        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let summary = session
            .run_turn("update config", tx, CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(summary.stop_reason, TurnStopReason::Completed);
        assert_eq!(
            std::fs::read_to_string(proj_dir.path().join("config.toml")).unwrap(),
            "mode = \"prod\"\n"
        );
        assert!(proj_dir.path().join("extra.md").exists());

        // One-Click Undo Entire Run restores everything!
        mgr.undo_run(&run_id).unwrap();
        assert_eq!(
            std::fs::read_to_string(proj_dir.path().join("config.toml")).unwrap(),
            "mode = \"dev\"\n"
        );
        assert!(!proj_dir.path().join("extra.md").exists());
    }
}
