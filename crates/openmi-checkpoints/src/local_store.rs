//! Content-addressed local object store for non-Git project folders.
//!
//! Stores exact pre-run file bytes under `%LOCALAPPDATA%\Openmi\projects\<project-id>\objects\<sha256>`
//! using atomic file writes.

use crate::CheckpointError;
use openmi_platform::fs_atomic::atomic_write_bytes;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Content-addressed local object store for a single non-Git project.
#[derive(Debug, Clone)]
pub struct LocalObjectStore {
    objects_dir: PathBuf,
}

impl LocalObjectStore {
    pub fn new(project_data_dir: &Path) -> Self {
        Self {
            objects_dir: project_data_dir.join("objects"),
        }
    }

    pub fn objects_dir(&self) -> &Path {
        &self.objects_dir
    }

    /// Persists `bytes` into the object store and returns its lowercase SHA-256 hex ID.
    pub fn put_object(&self, bytes: &[u8]) -> Result<String, CheckpointError> {
        let hash = sha256_hex(bytes);
        let obj_path = self.objects_dir.join(&hash);
        if !obj_path.exists() {
            atomic_write_bytes(&obj_path, bytes)?;
        }
        Ok(hash)
    }

    /// Reads exact raw bytes back from the object store by SHA-256 hash.
    pub fn get_object(&self, hash: &str) -> Result<Vec<u8>, CheckpointError> {
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(CheckpointError::InvalidObjectId(hash.to_string()));
        }
        let obj_path = self.objects_dir.join(hash);
        std::fs::read(&obj_path).map_err(|e| CheckpointError::Io {
            path: obj_path,
            source: e,
        })
    }
}

/// Computes lowercase hex SHA-256 digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Computes a deterministic 16-hex-char project folder ID from its canonical root path.
pub fn project_id_for_root(canonical_root: &Path) -> String {
    let norm = canonical_root.to_string_lossy().replace('\\', "/");
    let full = sha256_hex(norm.as_bytes());
    full[..16].to_string()
}
