//! Openmi Desktop Tauri v2 application host.

pub mod agent;
pub mod auth;
pub mod cloud;
pub mod pty;
pub mod state;
pub mod workspace;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

use crate::state::AppState;

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

pub fn run() {
    let app_state = AppState::new().expect("failed to initialize Openmi Desktop state");

    tauri::Builder::default()
        .manage(app_state)
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            // Forward any `openmi-desktop://` deep-link arguments to the running frontend.
            for arg in argv.into_iter().skip(1) {
                if arg.starts_with("openmi-desktop://") {
                    let _ = app.emit("deep-link-url", arg);
                }
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Register deep-link listener for `openmi-desktop://` URLs.
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                focus_main_window(&handle);
                for url in event.urls() {
                    let _ = handle.emit("deep-link-url", url.to_string());
                }
            });

            // Build system tray menu: New Chat / Terminal / Show / Quit.
            let new_chat = MenuItem::with_id(app, "tray_new_chat", "New Chat", true, None::<&str>)?;
            let terminal = MenuItem::with_id(app, "tray_terminal", "Terminal", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "tray_show", "Show Openmi Desktop", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "tray_quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&new_chat, &terminal, &show, &quit])?;

            let mut tray_builder = TrayIconBuilder::with_id("openmi-tray")
                .menu(&menu)
                .tooltip("Openmi Desktop")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_new_chat" => {
                        focus_main_window(app);
                        let _ = app.emit("tray-action", "new_chat");
                    }
                    "tray_terminal" => {
                        focus_main_window(app);
                        let _ = app.emit("tray-action", "terminal");
                    }
                    "tray_show" => {
                        focus_main_window(app);
                    }
                    "tray_quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _ = tray_builder.build(app);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Auth
            auth::auth_get_session,
            auth::auth_import_cli,
            auth::auth_logout,
            auth::auth_refresh,
            auth::auth_device_start,
            auth::auth_device_poll,
            auth::auth_email_login,
            auth::auth_email_signup,
            auth::auth_oauth_pkce_start,
            auth::auth_bind_account,
            // Agent & Checkpoints
            agent::agent_send_message,
            agent::agent_cancel_turn,
            agent::agent_respond_approval,
            agent::agent_respond_ask_user,
            agent::agent_list_models,
            agent::agent_new_chat,
            agent::agent_list_sessions,
            agent::agent_load_session,
            agent::agent_delete_session,
            agent::checkpoint_status,
            agent::checkpoint_undo,
            // Terminal (ConPTY / PTY)
            pty::terminal_detect_shells,
            pty::terminal_create,
            pty::terminal_write,
            pty::terminal_resize,
            pty::terminal_close,
            // Workspace, ZIP, MCP, Skills
            workspace::workspace_get_info,
            workspace::workspace_set_root,
            workspace::workspace_trust_current,
            workspace::workspace_list_dir,
            workspace::workspace_search_files,
            workspace::workspace_read_file,
            workspace::workspace_write_file,
            workspace::workspace_create_entry,
            workspace::workspace_rename_entry,
            workspace::workspace_delete_entry,
            workspace::workspace_reveal_in_explorer,
            workspace::workspace_backup_zip,
            workspace::workspace_restore_zip,
            workspace::mcp_get_config,
            workspace::mcp_save_config,
            workspace::skills_list,
            // Openmi Cloud & Android Parity
            cloud::cloud_get_config,
            cloud::cloud_function_call,
            cloud::cloud_rest_call,
            cloud::cloud_byok_probe_models,
            cloud::cloud_submit_payment_proof,
            cloud::cloud_fetch_exchange_rates,
            cloud::cloud_open_external,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Openmi Desktop");
}
