mod commands;
mod crypto;
mod db;
mod importer;
mod notifications;
mod oauth;
mod sync_client;
mod tray;

use commands::AppState;
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .setup(|app| {
            let app_dir = commands::init_app_dir(app.handle())?;
            let initial_lang = commands::load_saved_language(&app_dir);
            app.manage(AppState {
                db: Mutex::new(None),
                dek: Mutex::new(None),
                sync_lock: Mutex::new(()),
                pending_auth: Mutex::new(None),
                pause_auto_sync: Mutex::new(false),
                language: Mutex::new(initial_lang.clone()),
                app_dir,
            });
            tray::setup_tray(app.handle(), &initial_lang)?;
            if std::env::args().any(|arg| arg == "--minimized") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            notifications::start_notification_scheduler(app.handle().clone());
            sync_client::start_auto_sync_scheduler(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            tray::handle_window_close_to_tray(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_vault_status,
            commands::finish_welcome_offline,
            commands::reset_welcome_state,
            commands::set_auto_sync_paused,
            commands::cancel_bootstrap_auth,
            commands::setup_vault,
            commands::unlock_vault,
            commands::lock_vault,
            commands::change_master_password,
            commands::get_auto_unlock_enabled,
            commands::set_auto_unlock_enabled,
            commands::recover_local_vault,
            commands::restore_from_server_bundle,
            commands::get_public_auth_config,
            commands::start_bootstrap_google_login,
            commands::start_bootstrap_local_auth,
            commands::complete_bootstrap_new_vault,
            commands::complete_bootstrap_remote_bundle,
            commands::complete_bootstrap_existing_vault,
            commands::login_or_register_local_sync,
            commands::import_android_backup,
            commands::export_android_backup,
            commands::get_tags,
            commands::upsert_tag,
            commands::delete_tag,
            commands::get_streaks,
            commands::create_streak,
            commands::update_streak,
            commands::toggle_streak_today,
            commands::toggle_streak_date,
            commands::archive_streak,
            commands::delete_streak,
            commands::get_tasks,
            commands::create_task,
            commands::update_task,
            commands::toggle_task,
            commands::toggle_subtask,
            commands::archive_task,
            commands::delete_task,
            commands::restore_deleted,
            commands::permanently_delete_item,
            commands::empty_trash,
            commands::get_trash_items,
            commands::get_tasks_in_range,
            commands::create_week_activities,
            commands::delete_week_series,
            commands::get_diary_entry,
            commands::upsert_diary_entry,
            commands::get_diary_month_dates,
            commands::get_lists,
            commands::upsert_list,
            commands::delete_list,
            commands::get_sync_config,
            commands::save_server_url,
            commands::auth_with_google_token,
            commands::login_google_oauth,
            commands::adopt_server_key_bundle,
            commands::logout_sync,
            commands::delete_server_account,
            commands::get_sync_preview,
            commands::sync_now,
            commands::sync_now_with_options,
            commands::list_local_checkpoints,
            commands::create_local_checkpoint,
            commands::restore_local_checkpoint,
            commands::get_sync_conflicts,
            commands::resolve_sync_conflicts,
            commands::list_devices,
            commands::revoke_device,
            commands::get_server_backup_status,
            commands::trigger_server_backup,
            commands::restore_server_backup_slot,
            commands::get_app_logs,
            commands::get_medals,
            commands::reorder_entities,
            commands::set_app_language,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MyStreaks Desktop");
}
