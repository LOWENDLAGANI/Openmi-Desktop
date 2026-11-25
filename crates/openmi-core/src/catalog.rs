//! Dynamic `ai_models` catalog fetching with local disk cache fallback and
//! server-side `CreditStatus` RPC client (Zero BYOK).

use openmi_platform::fs_atomic::{atomic_write_bytes, openmi_local_data_dir};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use thiserror::Error;

/// Model entry served from Supabase `public.ai_models`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiModel {
    pub id: String,
    pub display_name: String,
    pub provider: String,
    pub credit_cost: u32,
    pub supports_tools: bool,
    pub context_window: u32,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default)]
    pub description: Option<String>,
}

/// Live server-side Credit status returned by `public.get_credit_status()`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreditStatus {
    pub user_id: String,
    pub tier: String,
    pub credit_balance: i32,
    pub daily_allowance: i32,
    pub daily_granted: i32,
    pub granted_now: i32,
    pub next_grant_at: String,
    pub server_time: String,
    pub turn_cost: i32,
}

#[derive(Debug, Error)]
pub enum CatalogError {
    #[error("network error: {0}")]
    Network(#[from] reqwest::Error),

    #[error("supabase returned HTTP {status}: {body}")]
    Http { status: u16, body: String },

    #[error("failed to parse response: {0}")]
    Parse(String),
}

/// Client for Openmi's Supabase REST endpoints (`ai_models`, `get_credit_status`, `ai-proxy`).
#[derive(Debug, Clone)]
pub struct SupabaseBackendClient {
    http: reqwest::Client,
    supabase_url: String,
    supabase_anon_key: String,
    cache_path: PathBuf,
}

impl SupabaseBackendClient {
    pub fn new(
        supabase_url: impl Into<String>,
        supabase_anon_key: impl Into<String>,
    ) -> Result<Self, CatalogError> {
        let http = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()?;
        let cache_path = openmi_local_data_dir().join("models_cache.json");
        Ok(Self {
            http,
            supabase_url: supabase_url.into().trim_end_matches('/').to_string(),
            supabase_anon_key: supabase_anon_key.into(),
            cache_path,
        })
    }

    /// Overrides the local cache path (useful for isolated tests).
    pub fn with_cache_path(mut self, path: impl Into<PathBuf>) -> Self {
        self.cache_path = path.into();
        self
    }

    /// Returns the streaming AI proxy endpoint URL for this Supabase project.
    pub fn ai_proxy_url(&self) -> String {
        format!("{}/functions/v1/ai-proxy", self.supabase_url)
    }

    /// Fetches active models from Supabase `ai_models`, atomically updates the local cache,
    /// and falls back to the local disk cache if offline or unreachable.
    pub async fn fetch_models_with_fallback(&self, supabase_jwt: &str) -> Vec<AiModel> {
        match self.fetch_models_remote(supabase_jwt).await {
            Ok(models) if !models.is_empty() => {
                let _ = save_models_cache(&self.cache_path, &models);
                models
            }
            Ok(_) | Err(_) => load_models_cache(&self.cache_path).unwrap_or_else(default_fallback_models),
        }
    }

    /// Fetches active models directly from Supabase PostgREST (`public.ai_models`).
    pub async fn fetch_models_remote(&self, supabase_jwt: &str) -> Result<Vec<AiModel>, CatalogError> {
        let url = format!(
            "{}/rest/v1/ai_models?is_active=eq.true&select=id,display_name,provider,credit_cost,supports_tools,context_window,sort_order,description&order=sort_order.asc,display_name.asc",
            self.supabase_url
        );

        let resp = self
            .http
            .get(&url)
            .header("apikey", &self.supabase_anon_key)
            .bearer_auth(supabase_jwt)
            .send()
            .await?;

        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let body = resp.text().await.unwrap_or_default();
            return Err(CatalogError::Http { status, body });
        }

        resp.json::<Vec<AiModel>>()
            .await
            .map_err(|e| CatalogError::Parse(e.to_string()))
    }

    /// Calls `public.get_credit_status()` to apply any due hourly pass grants and return
    /// live Credit balance, tier, and next grant countdown.
    pub async fn fetch_credit_status(&self, supabase_jwt: &str) -> Result<CreditStatus, CatalogError> {
        let url = format!("{}/rest/v1/rpc/get_credit_status", self.supabase_url);
        let resp = self
            .http
            .post(&url)
            .header("apikey", &self.supabase_anon_key)
            .bearer_auth(supabase_jwt)
            .json(&serde_json::json!({}))
            .send()
            .await?;

        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let body = resp.text().await.unwrap_or_default();
            return Err(CatalogError::Http { status, body });
        }

        let rows: Vec<CreditStatus> = resp
            .json()
            .await
            .map_err(|e| CatalogError::Parse(e.to_string()))?;

        rows.into_iter()
            .next()
            .ok_or_else(|| CatalogError::Parse("get_credit_status returned empty array".to_string()))
    }
}

/// Atomically persists the dynamic model catalog to `%LOCALAPPDATA%\Openmi\models_cache.json`.
pub fn save_models_cache(cache_path: &Path, models: &[AiModel]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(models).map_err(|e| e.to_string())?;
    atomic_write_bytes(cache_path, &bytes).map_err(|e| e.to_string())
}

/// Loads cached models from disk if present and valid JSON.
pub fn load_models_cache(cache_path: &Path) -> Option<Vec<AiModel>> {
    let bytes = std::fs::read(cache_path).ok()?;
    let models: Vec<AiModel> = serde_json::from_slice(&bytes).ok()?;
    if models.is_empty() {
        None
    } else {
        Some(models)
    }
}

/// Minimal offline fallback if the app has never reached Supabase yet.
pub fn default_fallback_models() -> Vec<AiModel> {
    vec![AiModel {
        id: "deepseek-chat".to_string(),
        display_name: "DeepSeek V3".to_string(),
        provider: "deepseek".to_string(),
        credit_cost: 3,
        supports_tools: true,
        context_window: 128_000,
        sort_order: 10,
        description: Some("Default cached fallback model (3 Credits/turn).".to_string()),
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn saves_and_reloads_models_cache_atomically() {
        let dir = TempDir::new().unwrap();
        let cache = dir.path().join("models_cache.json");

        let models = vec![
            AiModel {
                id: "deepseek-chat".into(),
                display_name: "DeepSeek V3".into(),
                provider: "deepseek".into(),
                credit_cost: 3,
                supports_tools: true,
                context_window: 128_000,
                sort_order: 10,
                description: None,
            },
            AiModel {
                id: "claude-sonnet-4".into(),
                display_name: "Claude Sonnet 4".into(),
                provider: "openrouter".into(),
                credit_cost: 3,
                supports_tools: true,
                context_window: 200_000,
                sort_order: 40,
                description: Some("Via OpenRouter".into()),
            },
        ];

        save_models_cache(&cache, &models).unwrap();
        let reloaded = load_models_cache(&cache).expect("load cached models");
        assert_eq!(reloaded, models);
    }
}
