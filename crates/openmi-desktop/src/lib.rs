//! `openmi-desktop`: Tauri 2 shell, IPC commands, and real-time ConPTY / Agent event streaming.

pub mod commands;
pub mod settings;
pub mod state;

use state::DesktopState;

/// Launches the Tauri 2 desktop application.
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "openmi=info,warn".into()),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(DesktopState::new())
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::acknowledge_full_access,
            commands::set_permission_mode,
            commands::open_project,
            commands::new_chat,
            commands::fetch_models,
            commands::fetch_credit_status,
            commands::send_turn,
            commands::cancel_turn,
            commands::resolve_approval,
            commands::terminal_take_over,
            commands::terminal_return_to_ai,
            commands::terminal_write_input,
            commands::terminal_resize,
            commands::list_checkpoint_runs,
            commands::get_run_diff,
            commands::undo_checkpoint_file,
            commands::undo_checkpoint_run,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Openmi Desktop");
}

#[cfg(test)]
mod tests {
    #[test]
    fn tauri_config_enforces_per_user_nsis_and_passive_updater() {
        let raw = include_str!("../tauri.conf.json");
        let cfg: serde_json::Value = serde_json::from_str(raw).expect("valid tauri.conf.json");

        assert_eq!(cfg["bundle"]["targets"], serde_json::json!(["nsis"]));
        assert_eq!(cfg["bundle"]["createUpdaterArtifacts"], serde_json::json!(true));
        assert_eq!(
            cfg["bundle"]["windows"]["nsis"]["installMode"],
            serde_json::json!("currentUser")
        );
        assert_eq!(
            cfg["plugins"]["updater"]["windows"]["installMode"],
            serde_json::json!("passive")
        );
        assert!(
            !raw.contains("DEEPSEEK_API_KEY") && !raw.contains("OPENROUTER_API_KEY"),
            "provider API keys must never appear in desktop config"
        );
    }
}
