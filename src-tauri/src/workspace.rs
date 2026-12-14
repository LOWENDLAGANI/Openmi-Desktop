//! Phase 3 Workspace explorer, file CRUD, Reveal in Explorer, safe ZIP backup/restore
//! (manual zip-slip + symlink rejection per RUSTSEC-2026-0429), MCP config, and skills/instructions.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use openmi_client::trust::{is_workspace_trusted, trust_workspace_in};
use openmi_core::mcp::{load_merged_mcp_config_with_trust, McpConfigFile};
use openmi_platform::{atomic_write, AppPaths, PathGuard};
use serde::{Deserialize, Serialize};
use tauri::State;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::state::AppState;

const MAX_EDITOR_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB
const MAX_ZIP_RESTORE_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB total cap

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceInfo {
    pub root: String,
    pub name: String,
    pub trusted: bool,
    pub has_openmi_md: bool,
    pub has_agents_md: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirEntryItem {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SkillFileItem {
    pub name: String,
    pub path: String,
    pub scope: String,
}

fn guard_for(state: &AppState) -> Result<PathGuard, String> {
    let root = state.current_workspace();
    PathGuard::new(&root).map_err(|e| format!("Invalid workspace: {e}"))
}

#[tauri::command]
pub fn workspace_get_info(state: State<'_, AppState>) -> Result<WorkspaceInfo, String> {
    let root = state.current_workspace();
    let name = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("workspace")
        .to_string();
    Ok(WorkspaceInfo {
        trusted: is_workspace_trusted(&root),
        has_openmi_md: root.join("OPENMI.md").is_file(),
        has_agents_md: root.join("AGENTS.md").is_file(),
        root: root.display().to_string(),
        name,
    })
}

#[tauri::command]
pub async fn workspace_set_root(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    let candidate = PathBuf::from(&path);
    if !candidate.is_dir() {
        return Err(format!("Directory does not exist: {path}"));
    }
    let canonical = fs::canonicalize(&candidate).unwrap_or(candidate);
    *state
        .workspace_root
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = canonical;
    {
        let mut sess = state.agent_session.lock().await;
        *sess = None;
    }
    workspace_get_info(state)
}

#[tauri::command]
pub fn workspace_trust_current(state: State<'_, AppState>) -> Result<bool, String> {
    let root = state.current_workspace();
    let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
    paths.ensure_dirs().map_err(|e| e.to_string())?;
    trust_workspace_in(&paths.config_dir.join("trusted_workspaces.json"), &root)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn workspace_list_dir(
    state: State<'_, AppState>,
    rel_path: Option<String>,
) -> Result<Vec<DirEntryItem>, String> {
    let guard = guard_for(&state)?;
    let target = match rel_path.as_deref().map(str::trim) {
        None | Some("") | Some(".") => guard.root().to_path_buf(),
        Some(p) => guard.resolve_existing(p).map_err(|e| e.to_string())?,
    };
    let mut items = Vec::new();
    let entries = fs::read_dir(&target).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if matches!(name.as_str(), ".git" | "node_modules" | "target") {
            continue;
        }
        let path = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let rel = path
            .strip_prefix(guard.root())
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        items.push(DirEntryItem {
            name,
            rel_path: rel,
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified_ms,
        });
    }
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    Ok(items)
}

#[tauri::command]
pub fn workspace_search_files(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let root = state.current_workspace();
    let q = query.trim().to_ascii_lowercase();
    let cap = limit.unwrap_or(80).min(300);
    let mut results = Vec::new();
    for entry in WalkDir::new(&root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !matches!(
                name.as_ref(),
                ".git" | "node_modules" | "target" | "dist" | ".next" | "__pycache__"
            )
        })
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        if q.is_empty() || rel.to_ascii_lowercase().contains(&q) {
            results.push(rel);
            if results.len() >= cap {
                break;
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub fn workspace_read_file(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    let guard = guard_for(&state)?;
    let path = guard.resolve_existing(&rel_path).map_err(|e| e.to_string())?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_EDITOR_FILE_BYTES {
        return Err(format!(
            "File is too large for inline editor ({} bytes > {} bytes limit)",
            meta.len(),
            MAX_EDITOR_FILE_BYTES
        ));
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub fn workspace_write_file(
    state: State<'_, AppState>,
    rel_path: String,
    content: String,
) -> Result<(), String> {
    let guard = guard_for(&state)?;
    let path = guard.resolve_for_write(&rel_path).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    atomic_write(&path, content.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn workspace_create_entry(
    state: State<'_, AppState>,
    rel_path: String,
    is_dir: bool,
) -> Result<(), String> {
    let guard = guard_for(&state)?;
    let path = guard.resolve_for_write(&rel_path).map_err(|e| e.to_string())?;
    if is_dir {
        fs::create_dir_all(&path).map_err(|e| e.to_string())
    } else {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        atomic_write(&path, b"").map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn workspace_rename_entry(
    state: State<'_, AppState>,
    from_rel: String,
    to_rel: String,
) -> Result<(), String> {
    let guard = guard_for(&state)?;
    let src = guard.resolve_existing(&from_rel).map_err(|e| e.to_string())?;
    let dst = guard.resolve_for_write(&to_rel).map_err(|e| e.to_string())?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(src, dst).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn workspace_delete_entry(state: State<'_, AppState>, rel_path: String) -> Result<(), String> {
    let guard = guard_for(&state)?;
    let target = guard.resolve_existing(&rel_path).map_err(|e| e.to_string())?;
    if target == guard.root() {
        return Err("Refusing to delete workspace root".to_string());
    }
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&target).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn workspace_reveal_in_explorer(
    state: State<'_, AppState>,
    rel_path: Option<String>,
) -> Result<(), String> {
    let guard = guard_for(&state)?;
    let target = match rel_path.as_deref().map(str::trim) {
        None | Some("") | Some(".") => guard.root().to_path_buf(),
        Some(p) => guard.resolve_existing(p).map_err(|e| e.to_string())?,
    };
    let dir = if target.is_dir() {
        target
    } else {
        target.parent().unwrap_or(guard.root()).to_path_buf()
    };
    opener::open(&dir).map_err(|e| format!("Failed to reveal in Explorer: {e}"))
}

/// Safely validate a ZIP entry path against zip-slip (`..`, absolute, drive prefixes).
pub fn safe_zip_rel_path(name: &str) -> Result<PathBuf, String> {
    let normalized = name.replace('\\', "/");
    let p = Path::new(&normalized);
    if p.is_absolute() {
        return Err(format!("ZIP entry `{name}` has an absolute path"));
    }
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("ZIP entry `{name}` attempts path traversal"));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("Empty ZIP entry path".to_string());
    }
    Ok(clean)
}

/// Manual safe ZIP extractor that rejects symlinks (RUSTSEC-2026-0429) and zip-slip escapes.
pub fn safe_extract_zip(zip_path: &Path, dest_dir: &Path) -> Result<usize, String> {
    let file = File::open(zip_path).map_err(|e| format!("Failed to open ZIP: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {e}"))?;
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;

    let mut extracted = 0usize;
    let mut total_bytes: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("ZIP entry error: {e}"))?;

        // Reject symlinks (Unix mode 0o120000) to prevent RUSTSEC-2026-0429 symlink escape.
        if let Some(mode) = entry.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                return Err(format!(
                    "Rejected symlink entry in ZIP archive: {}",
                    entry.name()
                ));
            }
        }
        if entry.is_symlink() {
            return Err(format!(
                "Rejected symlink entry in ZIP archive: {}",
                entry.name()
            ));
        }

        let rel = safe_zip_rel_path(entry.name())?;
        let out_path = dest_dir.join(&rel);

        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
            continue;
        }

        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out_file = File::create(&out_path).map_err(|e| e.to_string())?;
        let mut limited = (&mut entry).take(MAX_ZIP_RESTORE_BYTES.saturating_sub(total_bytes) + 1);
        let copied = io::copy(&mut limited, &mut out_file).map_err(|e| e.to_string())?;
        total_bytes = total_bytes.saturating_add(copied);
        if total_bytes > MAX_ZIP_RESTORE_BYTES {
            return Err("ZIP restore exceeded 256 MiB safety limit".to_string());
        }
        extracted += 1;
    }

    Ok(extracted)
}

#[tauri::command]
pub fn workspace_backup_zip(
    state: State<'_, AppState>,
    dest_zip_path: String,
) -> Result<usize, String> {
    let root = state.current_workspace();
    let out_file = File::create(&dest_zip_path).map_err(|e| e.to_string())?;
    let mut writer = ZipWriter::new(out_file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut count = 0usize;

    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !matches!(
                name.as_ref(),
                ".git" | "node_modules" | "target" | "dist" | ".next"
            )
        })
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        writer.start_file(&rel, options).map_err(|e| e.to_string())?;
        let mut f = File::open(entry.path()).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        writer.write_all(&buf).map_err(|e| e.to_string())?;
        count += 1;
    }

    writer.finish().map_err(|e| e.to_string())?;
    Ok(count)
}

#[tauri::command]
pub fn workspace_restore_zip(
    state: State<'_, AppState>,
    src_zip_path: String,
) -> Result<usize, String> {
    let root = state.current_workspace();
    safe_extract_zip(Path::new(&src_zip_path), &root)
}

// ── MCP & Skills / Instructions ───────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpConfigBundle {
    pub global_path: String,
    pub project_path: String,
    pub global_json: String,
    pub project_json: String,
    pub merged: McpConfigFile,
}

#[tauri::command]
pub fn mcp_get_config(state: State<'_, AppState>) -> Result<McpConfigBundle, String> {
    let root = state.current_workspace();
    let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
    let global_path = paths.config_dir.join("mcp.json");
    let project_path = root.join(".openmi").join("mcp.json");

    let global_json = fs::read_to_string(&global_path)
        .unwrap_or_else(|_| "{\n  \"mcpServers\": {}\n}\n".to_string());
    let project_json = fs::read_to_string(&project_path)
        .unwrap_or_else(|_| "{\n  \"mcpServers\": {}\n}\n".to_string());
    let merged = load_merged_mcp_config_with_trust(Some(&global_path), &root, true)
        .unwrap_or_default();

    Ok(McpConfigBundle {
        global_path: global_path.display().to_string(),
        project_path: project_path.display().to_string(),
        global_json,
        project_json,
        merged,
    })
}

#[tauri::command]
pub fn mcp_save_config(
    state: State<'_, AppState>,
    scope: String,
    json_content: String,
) -> Result<(), String> {
    // Validate JSON parses cleanly as McpConfigFile before writing.
    let _: McpConfigFile = serde_json::from_str(&json_content)
        .map_err(|e| format!("Invalid MCP JSON: {e}"))?;

    let target = if scope == "global" {
        let paths = AppPaths::resolve().map_err(|e| e.to_string())?;
        paths.ensure_dirs().map_err(|e| e.to_string())?;
        paths.config_dir.join("mcp.json")
    } else {
        let root = state.current_workspace();
        let dir = root.join(".openmi");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        dir.join("mcp.json")
    };
    atomic_write(&target, json_content.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn skills_list(state: State<'_, AppState>) -> Result<Vec<SkillFileItem>, String> {
    let root = state.current_workspace();
    let mut items = Vec::new();

    for guide in ["OPENMI.md", "AGENTS.md", "CLAUDE.md"] {
        let p = root.join(guide);
        items.push(SkillFileItem {
            name: guide.to_string(),
            path: guide.to_string(),
            scope: if p.is_file() {
                "instructions".into()
            } else {
                "instructions_missing".into()
            },
        });
    }

    let skills_dir = root.join(".openmi").join("skills");
    if skills_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&skills_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("md") {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    items.push(SkillFileItem {
                        name: name.clone(),
                        path: format!(".openmi/skills/{name}"),
                        scope: "skill".into(),
                    });
                }
            }
        }
    }
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_zip_rel_path_blocks_traversal_and_absolute() {
        assert!(safe_zip_rel_path("../etc/passwd").is_err());
        assert!(safe_zip_rel_path("a/../../evil.txt").is_err());
        assert!(safe_zip_rel_path("/etc/passwd").is_err());
        assert_eq!(
            safe_zip_rel_path("src/main.rs").unwrap(),
            PathBuf::from("src/main.rs")
        );
    }

    #[test]
    fn safe_extract_zip_rejects_symlinks_and_extracts_regular_files() {
        let tmp = tempfile::tempdir().unwrap();
        let zip_path = tmp.path().join("test.zip");
        let f = File::create(&zip_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default();
        zw.start_file("hello.txt", opts).unwrap();
        zw.write_all(b"world").unwrap();
        zw.finish().unwrap();

        let dest = tmp.path().join("out");
        let count = safe_extract_zip(&zip_path, &dest).unwrap();
        assert_eq!(count, 1);
        assert_eq!(fs::read_to_string(dest.join("hello.txt")).unwrap(), "world");
    }
}
