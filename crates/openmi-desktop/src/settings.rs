//! Local per-project settings stored strictly under `%LOCALAPPDATA%\Openmi\settings.json`.
//!
//! Stores per-project [`PermissionMode`], Full Access warning acknowledgement, and last opened
//! project folder. Zero API keys are ever stored locally (Zero BYOK).

use openmi_core::types::PermissionMode;
use openmi_platform::fs_atomic::{atomic_write_bytes, openmi_local_data_dir};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Persisted local desktop preferences.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LocalSettings {
    /// Last opened project folder path.
    pub last_project_root: Option<String>,
    /// One-time confirmation warning acknowledged before enabling Full Access.
    #[serde(default)]
    pub full_access_acknowledged: bool,
    /// Saved permission mode keyed by canonical project root path.
    #[serde(default)]
    pub project_modes: BTreeMap<String, PermissionMode>,
}

impl LocalSettings {
    pub fn default_path() -> PathBuf {
        openmi_local_data_dir().join("settings.json")
    }

    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        atomic_write_bytes(path, &bytes).map_err(|e| e.to_string())
    }

    pub fn permission_for_project(&self, project_root: &str) -> PermissionMode {
        self.project_modes
            .get(project_root)
            .copied()
            .unwrap_or(PermissionMode::Ask)
    }

    pub fn set_permission_for_project(&mut self, project_root: &str, mode: PermissionMode) {
        self.project_modes.insert(project_root.to_string(), mode);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn persists_per_project_permission_modes_and_full_access_ack() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("settings.json");

        let mut s = LocalSettings::load(&file);
        assert_eq!(s.permission_for_project("C:\\repo\\a"), PermissionMode::Ask);
        assert!(!s.full_access_acknowledged);

        s.set_permission_for_project("C:\\repo\\a", PermissionMode::Trusted);
        s.full_access_acknowledged = true;
        s.last_project_root = Some("C:\\repo\\a".into());
        s.save(&file).unwrap();

        let reloaded = LocalSettings::load(&file);
        assert_eq!(
            reloaded.permission_for_project("C:\\repo\\a"),
            PermissionMode::Trusted
        );
        assert!(reloaded.full_access_acknowledged);
        assert_eq!(reloaded.last_project_root.as_deref(), Some("C:\\repo\\a"));
    }
}
