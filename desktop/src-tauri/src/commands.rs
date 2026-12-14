use crate::crypto;
use crate::db;
use crate::importer::{self, ImportSummary};
use crate::oauth;
use crate::sync_client::{
    self, BackupSlotDto, DeviceDto, LocalCheckpointDto, PendingAuthSession, PublicAuthConfig,
    SyncConfigDto, SyncConflictDto, SyncPreviewDto, SyncResultDto,
};
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

pub struct AppState {
    pub db: Mutex<Option<Connection>>,
    pub dek: Mutex<Option<[u8; 32]>>,
    pub sync_lock: Mutex<()>,
    pub pending_auth: Mutex<Option<PendingAuthSession>>,
    pub pause_auto_sync: Mutex<bool>,
    pub language: Mutex<String>,
    pub app_dir: PathBuf,
}

#[derive(Serialize)]
pub struct VaultStatus {
    pub is_initialized: bool,
    pub is_unlocked: bool,
    pub needs_welcome: bool,
    pub is_authenticated: bool,
    pub auth_email: Option<String>,
    pub server_url: Option<String>,
}

#[derive(Serialize)]
pub struct BootstrapAuthDto {
    pub server_url: String,
    pub google_client_id: String,
    pub email: String,
    pub auth_type: String,
    pub has_remote_bundle: bool,
}

#[derive(Serialize)]
pub struct SetupResponse {
    pub recovery_key: String,
}

#[derive(Serialize)]
pub struct TagDto {
    pub sync_id: String,
    pub name: String,
    pub color: String,
    #[serde(rename = "type")]
    pub tag_type: String,
}

#[derive(Serialize)]
pub struct StreakDto {
    pub sync_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub streak_type: String,
    pub count: i32,
    pub is_completed: bool,
    pub is_archived: bool,
    pub order_index: i32,
    pub remind_hour: Option<i32>,
    pub remind_minute: Option<i32>,
    pub tag: Option<String>,
    pub completed_dates: Vec<i64>,
    pub notify_days: Vec<i32>,
}

#[derive(Serialize)]
pub struct SubTaskDto {
    pub sync_id: String,
    pub name: String,
    pub is_completed: bool,
}

#[derive(Serialize)]
pub struct TaskDto {
    pub sync_id: String,
    pub name: String,
    pub is_completed: bool,
    pub completion_date: Option<i64>,
    pub priority: i32,
    pub tag: Option<String>,
    pub notes: Option<String>,
    pub due_date: Option<i64>,
    pub end_date: Option<i64>,
    pub reminder_minutes_before: Option<i32>,
    pub recurrence_id: Option<String>,
    pub is_archived: bool,
    pub completion_note: Option<String>,
    pub is_all_day: bool,
    pub subtasks: Vec<SubTaskDto>,
}

#[derive(Deserialize)]
pub struct CreateStreakInput {
    pub name: String,
    #[serde(rename = "type")]
    pub streak_type: String,
    pub tag: Option<String>,
    pub remind_hour: Option<i32>,
    pub remind_minute: Option<i32>,
    #[serde(default)]
    pub notify_days: Vec<i32>,
}

#[derive(Deserialize)]
pub struct UpdateStreakInput {
    pub sync_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub streak_type: String,
    pub tag: Option<String>,
    pub remind_hour: Option<i32>,
    pub remind_minute: Option<i32>,
    #[serde(default)]
    pub notify_days: Vec<i32>,
}

#[derive(Deserialize)]
pub struct CreateTaskInput {
    pub name: String,
    pub priority: i32,
    pub tag: Option<String>,
    pub notes: Option<String>,
    pub due_date: Option<i64>,
    #[serde(default)]
    pub end_date: Option<i64>,
    #[serde(default)]
    pub reminder_minutes_before: Option<i32>,
    #[serde(default)]
    pub is_all_day: bool,
    pub subtasks: Vec<String>,
}

#[derive(Deserialize)]
pub struct UpdateSubTaskInput {
    pub sync_id: Option<String>,
    pub name: String,
    pub is_completed: bool,
}

#[derive(Deserialize)]
pub struct UpdateTaskInput {
    pub sync_id: String,
    pub name: String,
    pub priority: i32,
    pub tag: Option<String>,
    pub notes: Option<String>,
    pub due_date: Option<i64>,
    pub end_date: Option<i64>,
    pub reminder_minutes_before: Option<i32>,
    #[serde(default)]
    pub is_all_day: bool,
    pub subtasks: Vec<UpdateSubTaskInput>,
}

#[derive(Deserialize)]
pub struct UpsertTagInput {
    pub sync_id: Option<String>,
    pub name: String,
    pub color: String,
    #[serde(rename = "type")]
    pub tag_type: String,
}

#[derive(Serialize)]
pub struct TrashItemDto {
    pub entity_type: String,
    pub sync_id: String,
    pub label: String,
    pub deleted_at: i64,
}

#[derive(Deserialize)]
pub struct CreateWeekActivityInput {
    pub name: String,
    pub due_date: i64,
    pub end_date: Option<i64>,
    pub notes: Option<String>,
    pub reminder_minutes_before: Option<i32>,
    pub recurrence_id: Option<String>,
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub is_all_day: bool,
}

#[derive(Serialize)]
pub struct DiaryEntryDto {
    pub sync_id: String,
    pub date_iso: String,
    pub content: String,
    pub mood: Option<String>,
    pub updated_at: i64,
}

#[derive(Serialize)]
pub struct ListDto {
    pub sync_id: String,
    pub name: String,
    pub content: String,
    pub tag: Option<String>,
    pub background_color: Option<String>,
    pub is_pinned: bool,
    pub order_index: i32,
    pub is_archived: bool,
    pub checklist_json: String,
    pub updated_at: i64,
}

#[derive(Serialize)]
pub struct AppLogDto {
    pub sync_id: String,
    #[serde(rename = "type")]
    pub log_type: String,
    pub message: String,
    pub created_at: i64,
}

#[derive(Serialize)]
pub struct MedalDto {
    pub title: String,
    pub description: String,
    pub icon: String,
    pub unlocked: bool,
    pub detail: Option<String>,
}

#[derive(Deserialize)]
pub struct UpsertListInput {
    pub sync_id: Option<String>,
    pub name: String,
    pub content: String,
    pub tag: Option<String>,
    pub background_color: Option<String>,
    pub is_pinned: bool,
    pub is_archived: bool,
    #[serde(default)]
    pub checklist_json: Option<String>,
}

pub(crate) fn vault_config_path(app_dir: &Path) -> PathBuf {
    app_dir.join("vault.json")
}

fn db_file_path(app_dir: &Path) -> PathBuf {
    app_dir.join("mystreaks.db")
}

fn welcome_done_path(app_dir: &Path) -> PathBuf {
    app_dir.join("welcome_done")
}

fn force_welcome_path(app_dir: &Path) -> PathBuf {
    app_dir.join("force_welcome")
}

fn pending_logout_path(app_dir: &Path) -> PathBuf {
    app_dir.join("pending_logout")
}

fn language_path(app_dir: &Path) -> PathBuf {
    app_dir.join("language.txt")
}

pub fn load_saved_language(app_dir: &Path) -> String {
    let raw = std::fs::read_to_string(language_path(app_dir))
        .unwrap_or_else(|_| "pt".into())
        .trim()
        .to_lowercase();
    match raw.as_str() {
        "pt" | "en" | "es" | "it" | "de" | "tr" => raw,
        _ => "pt".to_string(),
    }
}

fn mark_welcome_done(app_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(app_dir).map_err(|e| e.to_string())?;
    let force_p = force_welcome_path(app_dir);
    if force_p.exists() {
        let _ = std::fs::remove_file(force_p);
    }
    std::fs::write(welcome_done_path(app_dir), "1").map_err(|e| e.to_string())
}

fn clear_welcome_done(app_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(app_dir).map_err(|e| e.to_string())?;
    let p = welcome_done_path(app_dir);
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    std::fs::write(force_welcome_path(app_dir), "1").map_err(|e| e.to_string())?;
    Ok(())
}

fn last_server_url_path(app_dir: &Path) -> PathBuf {
    app_dir.join("last_server_url.txt")
}

fn save_last_server_url(app_dir: &Path, url: &str) {
    let normalized = sync_client::normalize_server_url(url);
    if !normalized.is_empty() {
        let _ = std::fs::create_dir_all(app_dir);
        let _ = std::fs::write(last_server_url_path(app_dir), normalized);
    }
}

fn read_last_server_url(app_dir: &Path) -> Option<String> {
    std::fs::read_to_string(last_server_url_path(app_dir))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn log_action(conn: &Connection, log_type: &str, message: &str) {
    let _ = conn.execute(
        "INSERT INTO app_logs (sync_id, type, message, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![
            Uuid::new_v4().to_string(),
            log_type,
            message,
            chrono::Utc::now().timestamp_millis()
        ],
    );
}

fn period_start(date: NaiveDate, streak_type: &str) -> NaiveDate {
    match streak_type {
        "S" => {
            let days_from_mon = date.weekday().num_days_from_monday() as i64;
            date - Duration::days(days_from_mon)
        }
        "M" => NaiveDate::from_ymd_opt(date.year(), date.month(), 1).unwrap_or(date),
        _ => date,
    }
}

fn prev_period(date: NaiveDate, streak_type: &str) -> NaiveDate {
    match streak_type {
        "S" => date - Duration::weeks(1),
        "M" => {
            if date.month() == 1 {
                NaiveDate::from_ymd_opt(date.year() - 1, 12, 1).unwrap_or(date)
            } else {
                NaiveDate::from_ymd_opt(date.year(), date.month() - 1, 1).unwrap_or(date)
            }
        }
        _ => date - Duration::days(1),
    }
}

pub fn compute_streak_metrics(completed_dates: &[i64], streak_type: &str) -> (i32, bool) {
    if completed_dates.is_empty() {
        return (0, false);
    }

    let today = Local::now().date_naive();
    let today_period = period_start(today, streak_type);

    let periods: HashSet<NaiveDate> = completed_dates
        .iter()
        .filter_map(|ms| Local.timestamp_millis_opt(*ms).single())
        .map(|dt| period_start(dt.date_naive(), streak_type))
        .collect();

    let is_completed_today = periods.contains(&today_period);
    let mut cursor = if is_completed_today {
        today_period
    } else {
        let prev = prev_period(today_period, streak_type);
        if periods.contains(&prev) {
            prev
        } else {
            return (0, false);
        }
    };

    let mut count = 0;
    while periods.contains(&cursor) {
        count += 1;
        cursor = prev_period(cursor, streak_type);
    }

    (count, is_completed_today)
}

#[tauri::command]
pub fn get_vault_status(state: State<'_, AppState>) -> Result<VaultStatus, String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let is_initialized = cfg_path.exists();

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    if db_guard.is_none() && is_initialized {
        if let Some(dek) = crypto::load_dek_from_keyring() {
            if let Ok(conn) = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek) {
                *db_guard = Some(conn);
                *dek_guard = Some(dek);
            }
        }
    }

    let (is_authenticated, auth_email, server_url) = if let Some(conn) = db_guard.as_ref() {
        let sc = sync_client::get_sync_config(conn);
        let s_url = if sc.server_url.is_empty() {
            read_last_server_url(&state.app_dir)
        } else {
            save_last_server_url(&state.app_dir, &sc.server_url);
            Some(sc.server_url)
        };
        (sc.is_authenticated, sc.email, s_url)
    } else {
        (false, None, read_last_server_url(&state.app_dir))
    };

    let force_welcome = force_welcome_path(&state.app_dir).exists();
    if is_authenticated && !force_welcome && !welcome_done_path(&state.app_dir).exists() {
        let _ = mark_welcome_done(&state.app_dir);
    }

    let needs_welcome = force_welcome || (!welcome_done_path(&state.app_dir).exists() && !is_authenticated);

    Ok(VaultStatus {
        is_initialized,
        is_unlocked: db_guard.is_some(),
        needs_welcome,
        is_authenticated,
        auth_email,
        server_url,
    })
}

#[tauri::command]
pub fn finish_welcome_offline(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut pending) = state.pending_auth.lock() {
        *pending = None;
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = false;
    }
    mark_welcome_done(&state.app_dir)
}

#[tauri::command]
pub fn reset_welcome_state(state: State<'_, AppState>) -> Result<(), String> {
    clear_welcome_done(&state.app_dir)
}

#[tauri::command]
pub fn set_auto_sync_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    let mut guard = state.pause_auto_sync.lock().map_err(|e| e.to_string())?;
    *guard = paused;
    Ok(())
}

#[tauri::command]
pub fn cancel_bootstrap_auth(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut pending) = state.pending_auth.lock() {
        *pending = None;
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = false;
    }
    Ok(())
}

#[tauri::command]
pub fn setup_vault(state: State<'_, AppState>, password: String) -> Result<SetupResponse, String> {
    if password.len() < 8 {
        return Err("A Master Password deve ter pelo menos 8 caracteres.".into());
    }
    let cfg_path = vault_config_path(&state.app_dir);
    if cfg_path.exists() {
        return Err("O cofre já foi inicializado.".into());
    }

    let (dek, recovery_key) = crypto::create_vault(&cfg_path, &password)?;
    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    *db_guard = Some(conn);
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    *dek_guard = Some(dek);
    let _ = mark_welcome_done(&state.app_dir);

    Ok(SetupResponse { recovery_key })
}

fn apply_pending_logout_if_needed(app_dir: &Path, conn: &Connection) {
    let p = pending_logout_path(app_dir);
    if p.exists() {
        let _ = sync_client::logout_sync(conn);
        let _ = std::fs::remove_file(p);
    }
}

fn clear_pending_logout(app_dir: &Path) {
    let p = pending_logout_path(app_dir);
    if p.exists() {
        let _ = std::fs::remove_file(p);
    }
}

fn upload_key_bundle_or_queue(conn: &Connection, cfg_path: &Path) {
    if sync_client::upload_key_bundle(conn, cfg_path).is_err() {
        let _ = sync_client::mark_pending_key_bundle_upload(conn, true);
    }
}

#[tauri::command]
pub fn unlock_vault(state: State<'_, AppState>, password: String) -> Result<(), String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let dek = crypto::unlock_with_password(&cfg_path, &password)?;
    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
    apply_pending_logout_if_needed(&state.app_dir, &conn);

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    *db_guard = Some(conn);
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    *dek_guard = Some(dek);
    Ok(())
}

#[tauri::command]
pub fn lock_vault(state: State<'_, AppState>) -> Result<(), String> {
    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    *db_guard = None;
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    if let Some(mut d) = dek_guard.take() {
        crypto::zeroize_slice(&mut d);
    }
    let auto_unlock = crypto::read_vault_config(&vault_config_path(&state.app_dir))
        .map(|c| c.auto_unlock_enabled)
        .unwrap_or(false);
    if !auto_unlock {
        crypto::clear_dek_from_keyring();
    }
    Ok(())
}

#[tauri::command]
pub fn change_master_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<(), String> {
    let cfg_path = vault_config_path(&state.app_dir);
    crypto::change_master_password(&cfg_path, &current_password, &new_password)?;
    if let Ok(db_guard) = state.db.lock() {
        if let Some(conn) = db_guard.as_ref() {
            upload_key_bundle_or_queue(conn, &cfg_path);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn recover_local_vault(
    state: State<'_, AppState>,
    recovery_key: String,
    new_password: String,
) -> Result<(), String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let dek = crypto::recover_vault_with_recovery_key(&cfg_path, &recovery_key, &new_password)?;
    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
    apply_pending_logout_if_needed(&state.app_dir, &conn);

    upload_key_bundle_or_queue(&conn, &cfg_path);

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    *db_guard = Some(conn);
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    *dek_guard = Some(dek);
    Ok(())
}

#[tauri::command]
pub async fn restore_from_server_bundle(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    google_client_id: Option<String>,
    google_client_secret: Option<String>,
    secret: String,
    use_recovery_key: bool,
    new_password: Option<String>,
    device_name: String,
) -> Result<(), String> {
    let cfg_path = vault_config_path(&state.app_dir);
    if cfg_path.exists() {
        return Err("Já existe um cofre inicializado neste dispositivo.".into());
    }

    let s_url_cfg = server_url.clone();
    let cid_opt = google_client_id.clone();
    let resolved_cid = tauri::async_runtime::spawn_blocking(move || {
        sync_client::resolve_desktop_client_id(&s_url_cfg, cid_opt.as_deref())
    })
    .await
    .map_err(|e| format!("Erro ao resolver Client ID: {e}"))??;

    let csec = google_client_secret.filter(|s| !s.trim().is_empty());
    let (auth, bundle) = if let Some(secret_val) = csec {
        let cid = resolved_cid.clone();
        let id_token = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_oauth(&cid, Some(&secret_val))
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let s_url = server_url.clone();
        let dev = device_name.clone();
        tauri::async_runtime::spawn_blocking(move || {
            sync_client::authenticate_and_fetch_bundle(&s_url, &id_token, &dev)
        })
        .await
        .map_err(|e| format!("Erro ao obter cofre do servidor: {e}"))??
    } else {
        let cid = resolved_cid.clone();
        let pkce = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_pkce_code(&cid)
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let s_url = server_url.clone();
        let dev = device_name.clone();
        let cid_for_code = resolved_cid.clone();
        tauri::async_runtime::spawn_blocking(move || {
            sync_client::authenticate_code_and_fetch_bundle(
                &s_url,
                &pkce.code,
                &pkce.code_verifier,
                &pkce.redirect_uri,
                Some(&cid_for_code),
                &dev,
            )
        })
        .await
        .map_err(|e| format!("Erro ao obter cofre do servidor: {e}"))??
    };

    let dek = crypto::restore_vault_from_bundle(
        &cfg_path,
        bundle,
        &secret,
        use_recovery_key,
        new_password.as_deref(),
    )?;
    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
    sync_client::save_restored_session(&conn, &server_url, &resolved_cid, &auth, "google", &device_name)?;

    if use_recovery_key && new_password.is_some() {
        upload_key_bundle_or_queue(&conn, &cfg_path);
    }

    // Pull all E2EE records from server immediately
    let _ = sync_client::sync_now(&app, &conn, &dek);
    let _ = mark_welcome_done(&state.app_dir);

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    *db_guard = Some(conn);
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    *dek_guard = Some(dek);
    Ok(())
}

#[tauri::command]
pub fn import_android_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
) -> Result<ImportSummary, String> {
    let summary = {
        let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
        importer::import_backup_file(conn, Path::new(&file_path))?
    };
    sync_client::schedule_debounced_sync(app);
    Ok(summary)
}

#[tauri::command]
pub fn export_android_backup(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    importer::export_backup_file(conn, Path::new(&file_path))
}

#[tauri::command]
pub fn get_auto_unlock_enabled(state: State<'_, AppState>) -> Result<bool, String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let cfg = crypto::read_vault_config(&cfg_path)?;
    Ok(cfg.auto_unlock_enabled)
}

#[tauri::command]
pub fn set_auto_unlock_enabled(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    crypto::set_auto_unlock_enabled(&cfg_path, dek_guard.as_ref(), enabled)
}

#[tauri::command]
pub fn get_tags(state: State<'_, AppState>) -> Result<Vec<TagDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let mut stmt = conn
        .prepare("SELECT sync_id, name, color, type FROM tags WHERE deleted_at IS NULL ORDER BY name ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(TagDto {
                sync_id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                tag_type: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_tag(app: AppHandle, state: State<'_, AppState>, input: UpsertTagInput) -> Result<String, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("O nome da tag não pode estar vazio.".into());
    }
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let tag_type = match input.tag_type.as_str() {
        "S" | "T" | "L" => input.tag_type.as_str(),
        _ => "S",
    };
    let color = if input.color.trim().is_empty() {
        "#448AFF"
    } else {
        input.color.trim()
    };
    let sync_id = input
        .sync_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crypto::deterministic_sync_id("tag", &format!("{tag_type}:{name}")));

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let prev_name: Option<String> = tx
        .query_row(
            "SELECT name FROM tags WHERE sync_id = ?1",
            params![sync_id],
            |r| r.get(0),
        )
        .ok();

    tx.execute(
        "INSERT INTO tags (sync_id, name, color, type, updated_at, deleted_at, is_dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, 1)
         ON CONFLICT(sync_id) DO UPDATE SET
            name = excluded.name,
            color = excluded.color,
            type = excluded.type,
            updated_at = excluded.updated_at,
            deleted_at = NULL,
            is_dirty = 1",
        params![sync_id, name, color, tag_type, now],
    )
    .map_err(|e| e.to_string())?;

    if let Some(old_name) = prev_name {
        if !old_name.eq_ignore_ascii_case(name) || old_name != name {
            for table in ["streaks", "tasks", "lists"] {
                tx.execute(
                    &format!(
                        "UPDATE {table} SET tag = ?1, updated_at = ?2, is_dirty = 1
                         WHERE deleted_at IS NULL AND tag IS NOT NULL AND LOWER(tag) = LOWER(?3)"
                    ),
                    params![name, now, old_name],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;

    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(sync_id)
}

#[tauri::command]
pub fn delete_tag(app: AppHandle, state: State<'_, AppState>, sync_id: String) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE tags SET deleted_at = ?1, updated_at = ?1, is_dirty = 1 WHERE sync_id = ?2",
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn get_streaks(state: State<'_, AppState>, include_archived: bool) -> Result<Vec<StreakDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let sql = if include_archived {
        "SELECT sync_id, name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json
         FROM streaks WHERE deleted_at IS NULL ORDER BY is_archived ASC, order_index ASC, id DESC"
    } else {
        "SELECT sync_id, name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json
         FROM streaks WHERE deleted_at IS NULL AND is_archived = 0 ORDER BY order_index ASC, id DESC"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let streak_type: String = row.get(2)?;
            let completed_json: String = row.get(8)?;
            let notify_json: String = row.get(9)?;
            let completed_dates: Vec<i64> =
                serde_json::from_str(&completed_json).unwrap_or_default();
            let notify_days: Vec<i32> =
                serde_json::from_str(&notify_json).unwrap_or_default();
            let (count, is_completed) = compute_streak_metrics(&completed_dates, &streak_type);

            Ok(StreakDto {
                sync_id: row.get(0)?,
                name: row.get(1)?,
                streak_type,
                count,
                is_completed,
                is_archived: row.get::<_, i32>(3)? != 0,
                order_index: row.get(4)?,
                remind_hour: row.get(5)?,
                remind_minute: row.get(6)?,
                tag: row.get(7)?,
                completed_dates,
                notify_days,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_streak(app: AppHandle, state: State<'_, AppState>, input: CreateStreakInput) -> Result<String, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("O nome da streak não pode estar vazio.".into());
    }
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let sync_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp_millis();
    let notify_json = serde_json::to_string(&input.notify_days).unwrap_or_else(|_| "[]".into());

    conn.execute(
        "INSERT INTO streaks (sync_id, name, type, tag, remind_hour, remind_minute, notify_days_json, updated_at, is_dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)",
        params![
            sync_id,
            name,
            input.streak_type,
            input.tag.filter(|t| !t.trim().is_empty()),
            input.remind_hour,
            input.remind_minute,
            notify_json,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    log_action(conn, "STREAK_NOVA", &format!("Criou a streak '{name}'"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(sync_id)
}

#[tauri::command]
pub fn update_streak(app: AppHandle, state: State<'_, AppState>, input: UpdateStreakInput) -> Result<(), String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("O nome da streak não pode estar vazio.".into());
    }
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let notify_json = serde_json::to_string(&input.notify_days).unwrap_or_else(|_| "[]".into());

    conn.execute(
        "UPDATE streaks
         SET name = ?1, type = ?2, tag = ?3, remind_hour = ?4, remind_minute = ?5, notify_days_json = ?6, updated_at = ?7, is_dirty = 1
         WHERE sync_id = ?8 AND deleted_at IS NULL",
        params![
            name,
            input.streak_type,
            input.tag.filter(|t| !t.trim().is_empty()),
            input.remind_hour,
            input.remind_minute,
            notify_json,
            now,
            input.sync_id
        ],
    )
    .map_err(|e| e.to_string())?;

    log_action(conn, "STREAK", &format!("Atualizou a streak '{name}'"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

pub(crate) fn compute_history_json(completed_dates: &[i64], streak_type: &str) -> String {
    if completed_dates.is_empty() {
        return "[]".into();
    }
    let mut periods: Vec<NaiveDate> = completed_dates
        .iter()
        .filter_map(|ms| Local.timestamp_millis_opt(*ms).single())
        .map(|dt| period_start(dt.date_naive(), streak_type))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    periods.sort();

    let mut records: Vec<serde_json::Value> = Vec::new();
    let mut run_start = periods[0];
    let mut run_end = periods[0];
    let mut run_count = 1;

    for &p in periods.iter().skip(1) {
        if prev_period(p, streak_type) == run_end {
            run_end = p;
            run_count += 1;
        } else {
            if let (Some(s_dt), Some(e_dt)) = (
                run_start.and_hms_opt(12, 0, 0).and_then(|d| Local.from_local_datetime(&d).single()),
                run_end.and_hms_opt(12, 0, 0).and_then(|d| Local.from_local_datetime(&d).single()),
            ) {
                records.push(serde_json::json!({
                    "count": run_count,
                    "startDate": s_dt.timestamp_millis(),
                    "endDate": e_dt.timestamp_millis(),
                }));
            }
            run_start = p;
            run_end = p;
            run_count = 1;
        }
    }

    if let (Some(s_dt), Some(e_dt)) = (
        run_start.and_hms_opt(12, 0, 0).and_then(|d| Local.from_local_datetime(&d).single()),
        run_end.and_hms_opt(12, 0, 0).and_then(|d| Local.from_local_datetime(&d).single()),
    ) {
        records.push(serde_json::json!({
            "count": run_count,
            "startDate": s_dt.timestamp_millis(),
            "endDate": e_dt.timestamp_millis(),
        }));
    }

    serde_json::to_string(&records).unwrap_or_else(|_| "[]".into())
}

#[tauri::command]
pub fn toggle_streak_date(
    app: AppHandle,
    state: State<'_, AppState>,
    sync_id: String,
    date_iso: String,
) -> Result<(), String> {
    let target_date = NaiveDate::parse_from_str(date_iso.trim(), "%Y-%m-%d")
        .map_err(|_| "Data inválida (esperado YYYY-MM-DD).".to_string())?;
    if target_date > Local::now().date_naive() {
        return Err("Não é possível marcar datas futuras numa streak.".to_string());
    }
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let (name, streak_type, completed_json): (String, String, String) = conn
        .query_row(
            "SELECT name, type, completed_dates_json FROM streaks WHERE sync_id = ?1 AND deleted_at IS NULL",
            params![sync_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| e.to_string())?;

    let mut completed_dates: Vec<i64> =
        serde_json::from_str(&completed_json).unwrap_or_default();
    let target_period = period_start(target_date, &streak_type);

    let had_target = completed_dates.iter().any(|ms| {
        Local
            .timestamp_millis_opt(*ms)
            .single()
            .map(|dt| period_start(dt.date_naive(), &streak_type) == target_period)
            .unwrap_or(false)
    });

    if had_target {
        completed_dates.retain(|ms| {
            Local
                .timestamp_millis_opt(*ms)
                .single()
                .map(|dt| period_start(dt.date_naive(), &streak_type) != target_period)
                .unwrap_or(true)
        });
    } else {
        let ts = target_date
            .and_hms_opt(12, 0, 0)
            .and_then(|d| Local.from_local_datetime(&d).single())
            .map(|dt| dt.timestamp_millis())
            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
        completed_dates.push(ts);
    }

    let updated_json = serde_json::to_string(&completed_dates).map_err(|e| e.to_string())?;
    let history_json = compute_history_json(&completed_dates, &streak_type);
    let now = chrono::Utc::now().timestamp_millis();

    conn.execute(
        "UPDATE streaks SET completed_dates_json = ?1, history_json = ?2, updated_at = ?3, is_dirty = 1 WHERE sync_id = ?4",
        params![updated_json, history_json, now, sync_id],
    )
    .map_err(|e| e.to_string())?;

    log_action(
        conn,
        "STREAK",
        &format!(
            "{} '{}' em {}",
            if had_target { "Desmarcou" } else { "Concluiu" },
            name,
            date_iso
        ),
    );
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn toggle_streak_today(app: AppHandle, state: State<'_, AppState>, sync_id: String) -> Result<(), String> {
    let today_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();
    toggle_streak_date(app, state, sync_id, today_iso)
}

#[tauri::command]
pub fn archive_streak(app: AppHandle, state: State<'_, AppState>, sync_id: String, archived: bool) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE streaks SET is_archived = ?1, updated_at = ?2, is_dirty = 1 WHERE sync_id = ?3",
        params![archived as i32, now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn delete_streak(app: AppHandle, state: State<'_, AppState>, sync_id: String) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE streaks SET deleted_at = ?1, updated_at = ?1, is_dirty = 1 WHERE sync_id = ?2",
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    log_action(conn, "STREAK", "Eliminou uma streak");
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn get_tasks(
    state: State<'_, AppState>,
    include_archived: bool,
    include_recurring: Option<bool>,
) -> Result<Vec<TaskDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let show_recurring = include_recurring.unwrap_or(false);

    let sql = match (include_archived, show_recurring) {
        (true, true) =>
            "SELECT sync_id, name, is_completed, completion_date, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
             FROM tasks WHERE deleted_at IS NULL
             ORDER BY is_archived ASC, is_completed ASC, priority DESC, order_index ASC, id DESC",
        (true, false) =>
            "SELECT sync_id, name, is_completed, completion_date, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
             FROM tasks WHERE deleted_at IS NULL AND recurrence_id IS NULL
             ORDER BY is_archived ASC, is_completed ASC, priority DESC, order_index ASC, id DESC",
        (false, true) =>
            "SELECT sync_id, name, is_completed, completion_date, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
             FROM tasks WHERE deleted_at IS NULL AND is_archived = 0
             ORDER BY is_completed ASC, priority DESC, order_index ASC, id DESC",
        (false, false) =>
            "SELECT sync_id, name, is_completed, completion_date, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
             FROM tasks WHERE deleted_at IS NULL AND is_archived = 0 AND recurrence_id IS NULL
             ORDER BY is_completed ASC, priority DESC, order_index ASC, id DESC",
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut tasks = stmt
        .query_map([], |row| {
            Ok(TaskDto {
                sync_id: row.get(0)?,
                name: row.get(1)?,
                is_completed: row.get::<_, i32>(2)? != 0,
                completion_date: row.get(3)?,
                priority: row.get(4)?,
                tag: row.get(5)?,
                notes: row.get(6)?,
                due_date: row.get(7)?,
                end_date: row.get(8)?,
                reminder_minutes_before: row.get(9)?,
                recurrence_id: row.get(10)?,
                is_archived: row.get::<_, i32>(11)? != 0,
                completion_note: row.get(12)?,
                is_all_day: row.get::<_, i32>(13)? != 0,
                subtasks: Vec::new(),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut sub_map: std::collections::HashMap<String, Vec<SubTaskDto>> =
        std::collections::HashMap::new();
    {
        let mut sub_stmt = conn
            .prepare(
                "SELECT task_sync_id, sync_id, name, is_completed FROM subtasks
                 WHERE deleted_at IS NULL ORDER BY order_index ASC",
            )
            .map_err(|e| e.to_string())?;
        let sub_rows = sub_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    SubTaskDto {
                        sync_id: row.get(1)?,
                        name: row.get(2)?,
                        is_completed: row.get::<_, i32>(3)? != 0,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in sub_rows {
            let (task_sid, sub) = row.map_err(|e| e.to_string())?;
            sub_map.entry(task_sid).or_default().push(sub);
        }
    }

    for task in &mut tasks {
        if let Some(subs) = sub_map.remove(&task.sync_id) {
            task.subtasks = subs;
        }
    }

    Ok(tasks)
}

#[tauri::command]
pub fn create_task(app: AppHandle, state: State<'_, AppState>, input: CreateTaskInput) -> Result<String, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("O nome da tarefa não pode estar vazio.".into());
    }
    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
    let task_sync_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp_millis();

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO tasks (sync_id, name, priority, tag, notes, due_date, end_date, reminder_minutes_before, is_all_day, updated_at, is_dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1)",
        params![
            task_sync_id,
            name,
            input.priority.clamp(1, 5),
            input.tag.filter(|t| !t.trim().is_empty()),
            input.notes.filter(|n| !n.trim().is_empty()),
            input.due_date,
            input.end_date,
            input.reminder_minutes_before,
            input.is_all_day as i32,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    for (idx, sub_name) in input.subtasks.into_iter().enumerate() {
        let trimmed = sub_name.trim();
        if trimmed.is_empty() {
            continue;
        }
        tx.execute(
            "INSERT INTO subtasks (sync_id, task_sync_id, name, order_index, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![Uuid::new_v4().to_string(), task_sync_id, trimmed, idx as i32, now],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    log_action(conn, "TAREFA_NOVA", &format!("Criou a tarefa '{name}'"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(task_sync_id)
}

#[tauri::command]
pub fn update_task(app: AppHandle, state: State<'_, AppState>, input: UpdateTaskInput) -> Result<(), String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("O nome da tarefa não pode estar vazio.".into());
    }
    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE tasks
         SET name = ?1, priority = ?2, tag = ?3, notes = ?4, due_date = ?5, end_date = ?6,
             reminder_minutes_before = ?7, is_all_day = ?8, updated_at = ?9, is_dirty = 1
         WHERE sync_id = ?10 AND deleted_at IS NULL",
        params![
            name,
            input.priority.clamp(1, 5),
            input.tag.filter(|t| !t.trim().is_empty()),
            input.notes.filter(|n| !n.trim().is_empty()),
            input.due_date,
            input.end_date,
            input.reminder_minutes_before,
            input.is_all_day as i32,
            now,
            input.sync_id
        ],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "UPDATE subtasks SET deleted_at = ?1, updated_at = ?1 WHERE task_sync_id = ?2",
        params![now, input.sync_id],
    )
    .map_err(|e| e.to_string())?;

    for (idx, sub) in input.subtasks.into_iter().enumerate() {
        let sname = sub.name.trim().to_string();
        if sname.is_empty() {
            continue;
        }
        let sub_sid = sub
            .sync_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        tx.execute(
            "INSERT INTO subtasks (sync_id, task_sync_id, name, is_completed, order_index, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
             ON CONFLICT(sync_id) DO UPDATE SET
                name = excluded.name,
                is_completed = excluded.is_completed,
                order_index = excluded.order_index,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![sub_sid, input.sync_id, sname, sub.is_completed as i32, idx as i32, now],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    log_action(conn, "TAREFA", &format!("Atualizou a tarefa '{name}'"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn toggle_task(
    app: AppHandle,
    state: State<'_, AppState>,
    sync_id: String,
    is_completed: bool,
    completion_note: Option<String>,
) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let completion_date = if is_completed { Some(now) } else { None };
    let note = if is_completed {
        completion_note.filter(|n| !n.trim().is_empty())
    } else {
        None
    };

    let task_name: String = conn
        .query_row("SELECT name FROM tasks WHERE sync_id = ?1", params![sync_id], |r| r.get(0))
        .unwrap_or_else(|_| "Tarefa".into());

    conn.execute(
        "UPDATE tasks SET is_completed = ?1, completion_date = ?2, completion_note = ?3, updated_at = ?4, is_dirty = 1
         WHERE sync_id = ?5",
        params![is_completed as i32, completion_date, note, now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    log_action(
        conn,
        "TAREFA",
        &format!(
            "{} a tarefa '{}'",
            if is_completed { "Concluiu" } else { "Reabriu" },
            task_name
        ),
    );
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn toggle_subtask(
    app: AppHandle,
    state: State<'_, AppState>,
    sync_id: String,
    is_completed: bool,
) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();

    conn.execute(
        "UPDATE subtasks SET is_completed = ?1, updated_at = ?2 WHERE sync_id = ?3",
        params![is_completed as i32, now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE tasks SET updated_at = ?1, is_dirty = 1
         WHERE sync_id = (SELECT task_sync_id FROM subtasks WHERE sync_id = ?2)",
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn archive_task(app: AppHandle, state: State<'_, AppState>, sync_id: String, archived: bool) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE tasks SET is_archived = ?1, updated_at = ?2, is_dirty = 1 WHERE sync_id = ?3",
        params![archived as i32, now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn delete_task(app: AppHandle, state: State<'_, AppState>, sync_id: String) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE tasks SET deleted_at = ?1, updated_at = ?1, is_dirty = 1 WHERE sync_id = ?2",
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    log_action(conn, "TAREFA", "Eliminou uma tarefa");
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn restore_deleted(
    app: AppHandle,
    state: State<'_, AppState>,
    entity_type: String,
    sync_id: String,
) -> Result<(), String> {
    let table = match entity_type.as_str() {
        "streak" => "streaks",
        "task" => "tasks",
        "list" => "lists",
        "tag" => "tags",
        "diary" => "diary_entries",
        _ => return Err("Tipo de entidade não suportado para restauro.".into()),
    };
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        &format!("UPDATE {table} SET deleted_at = NULL, updated_at = ?1, is_dirty = 1 WHERE sync_id = ?2"),
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn permanently_delete_item(
    state: State<'_, AppState>,
    entity_type: String,
    sync_id: String,
) -> Result<(), String> {
    let table = match entity_type.as_str() {
        "streak" => "streaks",
        "task" => "tasks",
        "list" => "lists",
        "tag" => "tags",
        "diary" => "diary_entries",
        _ => return Err("Tipo de entidade inválido.".into()),
    };
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    conn.execute(
        &format!("DELETE FROM {table} WHERE sync_id = ?1 AND deleted_at IS NOT NULL"),
        params![sync_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let mut removed = 0usize;
    for table in ["streaks", "tasks", "lists", "tags", "diary_entries"] {
        removed += conn
            .execute(&format!("DELETE FROM {table} WHERE deleted_at IS NOT NULL"), [])
            .map_err(|e| e.to_string())?;
    }
    Ok(removed)
}

#[tauri::command]
pub fn get_trash_items(state: State<'_, AppState>) -> Result<Vec<TrashItemDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let mut items = Vec::new();
    for (etype, table, label_col) in [
        ("streak", "streaks", "name"),
        ("task", "tasks", "name"),
        ("list", "lists", "name"),
        ("tag", "tags", "name"),
        ("diary", "diary_entries", "date_iso"),
    ] {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT sync_id, {label_col}, deleted_at FROM {table} WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 50"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(TrashItemDto {
                    entity_type: etype.to_string(),
                    sync_id: r.get(0)?,
                    label: r.get(1)?,
                    deleted_at: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows.flatten() {
            items.push(r);
        }
    }
    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(items)
}

#[tauri::command]
pub fn get_tasks_in_range(
    state: State<'_, AppState>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<TaskDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let mut stmt = conn
        .prepare(
            "SELECT sync_id, name, is_completed, completion_date, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day
             FROM tasks
             WHERE deleted_at IS NULL AND is_archived = 0 AND due_date IS NOT NULL
               AND COALESCE(end_date, due_date) >= ?1 AND COALESCE(end_date, due_date) <= ?2
             ORDER BY is_all_day DESC, due_date ASC, priority DESC",
        )
        .map_err(|e| e.to_string())?;

    let mut tasks = stmt
        .query_map(params![start_ms, end_ms], |row| {
            Ok(TaskDto {
                sync_id: row.get(0)?,
                name: row.get(1)?,
                is_completed: row.get::<_, i32>(2)? != 0,
                completion_date: row.get(3)?,
                priority: row.get(4)?,
                tag: row.get(5)?,
                notes: row.get(6)?,
                due_date: row.get(7)?,
                end_date: row.get(8)?,
                reminder_minutes_before: row.get(9)?,
                recurrence_id: row.get(10)?,
                is_archived: row.get::<_, i32>(11)? != 0,
                completion_note: row.get(12)?,
                is_all_day: row.get::<_, i32>(13)? != 0,
                subtasks: Vec::new(),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    if !tasks.is_empty() {
        let mut sub_map: std::collections::HashMap<String, Vec<SubTaskDto>> =
            std::collections::HashMap::new();
        let mut sub_stmt = conn
            .prepare(
                "SELECT s.task_sync_id, s.sync_id, s.name, s.is_completed
                 FROM subtasks s
                 INNER JOIN tasks t ON t.sync_id = s.task_sync_id
                 WHERE t.deleted_at IS NULL AND t.is_archived = 0 AND t.due_date IS NOT NULL
                   AND COALESCE(t.end_date, t.due_date) >= ?1 AND COALESCE(t.end_date, t.due_date) <= ?2 AND s.deleted_at IS NULL
                 ORDER BY s.order_index ASC",
            )
            .map_err(|e| e.to_string())?;
        let sub_rows = sub_stmt
            .query_map(params![start_ms, end_ms], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    SubTaskDto {
                        sync_id: row.get(1)?,
                        name: row.get(2)?,
                        is_completed: row.get::<_, i32>(3)? != 0,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in sub_rows {
            let (task_sid, sub) = row.map_err(|e| e.to_string())?;
            sub_map.entry(task_sid).or_default().push(sub);
        }
        for task in &mut tasks {
            if let Some(subs) = sub_map.remove(&task.sync_id) {
                task.subtasks = subs;
            }
        }
    }

    Ok(tasks)
}

#[tauri::command]
pub fn create_week_activities(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<CreateWeekActivityInput>,
) -> Result<(), String> {
    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let tx = conn.transaction().map_err(|e| e.to_string())?;

    for item in items {
        let name = item.name.trim();
        if name.is_empty() {
            continue;
        }
        tx.execute(
            "INSERT INTO tasks (sync_id, name, priority, tag, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_all_day, updated_at, is_dirty)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1)",
            params![
                Uuid::new_v4().to_string(),
                name,
                item.priority.unwrap_or(3).clamp(1, 5),
                item.tag.filter(|t| !t.trim().is_empty()),
                item.notes.filter(|n| !n.trim().is_empty()),
                item.due_date,
                item.end_date,
                item.reminder_minutes_before,
                item.recurrence_id,
                item.is_all_day as i32,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn delete_week_series(
    app: AppHandle,
    state: State<'_, AppState>,
    recurrence_id: String,
) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE tasks SET deleted_at = ?1, updated_at = ?1, is_dirty = 1 WHERE recurrence_id = ?2",
        params![now, recurrence_id],
    )
    .map_err(|e| e.to_string())?;
    log_action(conn, "SEMANA", "Eliminou série semanal");
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn get_diary_entry(
    state: State<'_, AppState>,
    date_iso: String,
) -> Result<Option<DiaryEntryDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let mut stmt = conn
        .prepare(
            "SELECT sync_id, date_iso, content, mood, updated_at
             FROM diary_entries WHERE date_iso = ?1 AND deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;

    let mut rows = stmt
        .query_map(params![date_iso], |row| {
            Ok(DiaryEntryDto {
                sync_id: row.get(0)?,
                date_iso: row.get(1)?,
                content: row.get(2)?,
                mood: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;

    match rows.next() {
        Some(res) => res.map(Some).map_err(|e| e.to_string()),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn upsert_diary_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    date_iso: String,
    content: String,
    mood: Option<String>,
) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let sync_id = crypto::deterministic_sync_id("diary", &date_iso);

    conn.execute(
        "INSERT INTO diary_entries (sync_id, date_iso, content, mood, updated_at, is_dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, 1)
         ON CONFLICT(date_iso) DO UPDATE SET
            content = excluded.content,
            mood = excluded.mood,
            updated_at = excluded.updated_at,
            deleted_at = NULL,
            is_dirty = 1",
        params![sync_id, date_iso, content, mood, now],
    )
    .map_err(|e| e.to_string())?;
    log_action(conn, "DIARIO", &format!("Guardou entrada do diário ({date_iso})"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn get_diary_month_dates(
    state: State<'_, AppState>,
    year_month: String,
) -> Result<Vec<String>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let prefix = format!("{year_month}-%");

    let mut stmt = conn
        .prepare(
            "SELECT date_iso FROM diary_entries
             WHERE deleted_at IS NULL AND date_iso LIKE ?1
               AND (TRIM(content) != '' OR (mood IS NOT NULL AND TRIM(mood) != ''))",
        )
        .map_err(|e| e.to_string())?;

    let dates = stmt
        .query_map(params![prefix], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(dates)
}

#[tauri::command]
pub fn get_lists(
    state: State<'_, AppState>,
    include_archived: bool,
) -> Result<Vec<ListDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let sql = if include_archived {
        "SELECT sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived, checklist_json, updated_at
         FROM lists WHERE deleted_at IS NULL
         ORDER BY is_archived ASC, is_pinned DESC, order_index ASC, updated_at DESC"
    } else {
        "SELECT sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived, checklist_json, updated_at
         FROM lists WHERE deleted_at IS NULL AND is_archived = 0
         ORDER BY is_pinned DESC, order_index ASC, updated_at DESC"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let lists = stmt
        .query_map([], |row| {
            Ok(ListDto {
                sync_id: row.get(0)?,
                name: row.get(1)?,
                content: row.get(2)?,
                tag: row.get(3)?,
                background_color: row.get(4)?,
                is_pinned: row.get::<_, i32>(5)? != 0,
                order_index: row.get(6)?,
                is_archived: row.get::<_, i32>(7)? != 0,
                checklist_json: row.get::<_, String>(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(lists)
}

#[tauri::command]
pub fn upsert_list(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpsertListInput,
) -> Result<String, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let title = if input.name.trim().is_empty() {
        "Sem título".to_string()
    } else {
        input.name.trim().to_string()
    };

    let sync_id = input.sync_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let checklist_json = input
        .checklist_json
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("[]")
        .to_string();
    conn.execute(
        "INSERT INTO lists (sync_id, name, content, tag, background_color, is_pinned, is_archived, checklist_json, updated_at, is_dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1)
         ON CONFLICT(sync_id) DO UPDATE SET
            name = excluded.name,
            content = excluded.content,
            tag = excluded.tag,
            background_color = excluded.background_color,
            is_pinned = excluded.is_pinned,
            is_archived = excluded.is_archived,
            checklist_json = excluded.checklist_json,
            updated_at = excluded.updated_at,
            deleted_at = NULL,
            is_dirty = 1",
        params![
            sync_id,
            title,
            input.content,
            input.tag.filter(|t| !t.trim().is_empty()),
            input.background_color,
            input.is_pinned as i32,
            input.is_archived as i32,
            checklist_json,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    log_action(conn, "LISTA", &format!("Guardou a nota '{title}'"));
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(sync_id)
}

#[tauri::command]
pub fn delete_list(app: AppHandle, state: State<'_, AppState>, sync_id: String) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE lists SET deleted_at = ?1, updated_at = ?1, is_dirty = 1 WHERE sync_id = ?2",
        params![now, sync_id],
    )
    .map_err(|e| e.to_string())?;
    log_action(conn, "LISTA", "Eliminou uma nota");
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

pub fn init_app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))
}

#[tauri::command]
pub fn get_sync_config(state: State<'_, AppState>) -> Result<SyncConfigDto, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    Ok(sync_client::get_sync_config(conn))
}

#[tauri::command]
pub fn save_server_url(state: State<'_, AppState>, server_url: String) -> Result<(), String> {
    save_last_server_url(&state.app_dir, &server_url);
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::save_server_url(conn, &server_url)
}

#[tauri::command]
pub fn auth_with_google_token(
    state: State<'_, AppState>,
    server_url: String,
    id_token: String,
    device_name: String,
) -> Result<SyncConfigDto, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let _cfg = sync_client::auth_with_google_token(conn, &server_url, &id_token, &device_name)?;
    let cfg_path = vault_config_path(&state.app_dir);
    let _ = sync_client::ensure_or_upload_key_bundle(conn, &cfg_path);
    Ok(sync_client::get_sync_config(conn))
}

#[tauri::command]
pub async fn login_google_oauth(
    state: State<'_, AppState>,
    server_url: String,
    google_client_id: Option<String>,
    google_client_secret: Option<String>,
    device_name: String,
) -> Result<SyncConfigDto, String> {
    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::save_server_url(conn, &server_url)?;
    }

    let s_url_cfg = server_url.clone();
    let cid_opt = google_client_id.clone();
    let resolved_cid = tauri::async_runtime::spawn_blocking(move || {
        sync_client::resolve_desktop_client_id(&s_url_cfg, cid_opt.as_deref())
    })
    .await
    .map_err(|e| format!("Erro ao resolver Client ID: {e}"))??;

    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::save_oauth_client_id(conn, &resolved_cid)?;
    }

    let csec = google_client_secret.filter(|s| !s.trim().is_empty());
    if let Some(secret_val) = csec {
        let cid = resolved_cid.clone();
        let id_token = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_oauth(&cid, Some(&secret_val))
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::auth_with_google_token(conn, &server_url, &id_token, &device_name)?;
    } else {
        let cid = resolved_cid.clone();
        let pkce = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_pkce_code(&cid)
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::auth_with_google_code(
            conn,
            &server_url,
            &pkce.code,
            &pkce.code_verifier,
            &pkce.redirect_uri,
            Some(&resolved_cid),
            &device_name,
        )?;
    }

    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let cfg_path = vault_config_path(&state.app_dir);
    sync_client::ensure_or_upload_key_bundle(conn, &cfg_path)?;
    let _ = mark_welcome_done(&state.app_dir);
    Ok(sync_client::get_sync_config(conn))
}

#[tauri::command]
pub async fn get_public_auth_config(server_url: String) -> Result<PublicAuthConfig, String> {
    tauri::async_runtime::spawn_blocking(move || sync_client::get_public_auth_config(&server_url))
        .await
        .map_err(|e| format!("Erro ao contactar servidor: {e}"))?
}

#[tauri::command]
pub async fn start_bootstrap_google_login(
    state: State<'_, AppState>,
    server_url: String,
    google_client_id: Option<String>,
    google_client_secret: Option<String>,
    device_name: String,
) -> Result<BootstrapAuthDto, String> {
    save_last_server_url(&state.app_dir, &server_url);
    let s_url_cfg = server_url.clone();
    let cid_opt = google_client_id.clone();
    let resolved_cid = tauri::async_runtime::spawn_blocking(move || {
        sync_client::resolve_desktop_client_id(&s_url_cfg, cid_opt.as_deref())
    })
    .await
    .map_err(|e| format!("Erro ao resolver Client ID: {e}"))??;

    let csec = google_client_secret.filter(|s| !s.trim().is_empty());
    let pending = if let Some(secret_val) = csec {
        let cid = resolved_cid.clone();
        let id_token = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_oauth(&cid, Some(&secret_val))
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let s_url = server_url.clone();
        let dev = device_name.clone();
        let cid2 = resolved_cid.clone();
        tauri::async_runtime::spawn_blocking(move || {
            sync_client::bootstrap_auth_google_token(&s_url, &cid2, &id_token, &dev)
        })
        .await
        .map_err(|e| format!("Erro ao autenticar no servidor: {e}"))??
    } else {
        let cid = resolved_cid.clone();
        let pkce = tauri::async_runtime::spawn_blocking(move || {
            oauth::run_google_loopback_pkce_code(&cid)
        })
        .await
        .map_err(|e| format!("Erro na tarefa OAuth: {e}"))??;

        let s_url = server_url.clone();
        let dev = device_name.clone();
        let cid2 = resolved_cid.clone();
        tauri::async_runtime::spawn_blocking(move || {
            sync_client::bootstrap_auth_google_code(
                &s_url,
                &cid2,
                &pkce.code,
                &pkce.code_verifier,
                &pkce.redirect_uri,
                &dev,
            )
        })
        .await
        .map_err(|e| format!("Erro ao autenticar no servidor: {e}"))??
    };

    let dto = BootstrapAuthDto {
        server_url: pending.server_url.clone(),
        google_client_id: pending.google_client_id.clone(),
        email: pending.auth.email.clone(),
        auth_type: pending.auth_type.clone(),
        has_remote_bundle: pending.remote_bundle.is_some(),
    };
    {
        let mut p_guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        *p_guard = Some(pending);
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = true;
    }
    Ok(dto)
}

#[tauri::command]
pub async fn start_bootstrap_local_auth(
    state: State<'_, AppState>,
    server_url: String,
    username: String,
    password: String,
    is_register: bool,
    device_name: String,
) -> Result<BootstrapAuthDto, String> {
    save_last_server_url(&state.app_dir, &server_url);
    let pending = tauri::async_runtime::spawn_blocking(move || {
        sync_client::bootstrap_auth_local(&server_url, &username, &password, is_register, &device_name)
    })
    .await
    .map_err(|e| format!("Erro ao autenticar no servidor: {e}"))??;

    let dto = BootstrapAuthDto {
        server_url: pending.server_url.clone(),
        google_client_id: pending.google_client_id.clone(),
        email: pending.auth.email.clone(),
        auth_type: pending.auth_type.clone(),
        has_remote_bundle: pending.remote_bundle.is_some(),
    };
    {
        let mut p_guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        *p_guard = Some(pending);
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = true;
    }
    Ok(dto)
}

#[tauri::command]
pub fn complete_bootstrap_new_vault(
    state: State<'_, AppState>,
    password: String,
) -> Result<SetupResponse, String> {
    if password.len() < 8 {
        return Err("A Master Password deve ter pelo menos 8 caracteres.".into());
    }
    let cfg_path = vault_config_path(&state.app_dir);
    if cfg_path.exists() {
        return Err("Já existe um cofre inicializado neste dispositivo.".into());
    }
    let pending = {
        let guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        guard.clone().ok_or("Sessão de autenticação pendente não encontrada.")?
    };

    let (dek, recovery_key) = crypto::create_vault(&cfg_path, &password)?;
    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
    sync_client::save_restored_session(
        &conn,
        &pending.server_url,
        &pending.google_client_id,
        &pending.auth,
        &pending.auth_type,
        &pending.device_name,
    )?;
    sync_client::ensure_or_upload_key_bundle(&conn, &cfg_path)?;

    {
        let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
        *db_guard = Some(conn);
        let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        *dek_guard = Some(dek);
        let mut p_guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        *p_guard = None;
        if let Ok(mut paused) = state.pause_auto_sync.lock() {
            *paused = false;
        }
    }
    let _ = mark_welcome_done(&state.app_dir);
    Ok(SetupResponse { recovery_key })
}

#[tauri::command]
pub fn complete_bootstrap_remote_bundle(
    state: State<'_, AppState>,
    secret: String,
    use_recovery_key: bool,
    new_password: Option<String>,
    replace_existing: Option<bool>,
) -> Result<(), String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let db_path = db_file_path(&state.app_dir);
    let replace = replace_existing.unwrap_or(false);
    if cfg_path.exists() && !replace {
        return Err("Já existe um cofre inicializado neste dispositivo.".into());
    }
    let pending = {
        let guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        guard.clone().ok_or("Sessão de autenticação pendente não encontrada.")?
    };
    let bundle = pending
        .remote_bundle
        .clone()
        .ok_or("Nenhum cofre remoto associado a esta sessão.")?;

    // Validate secret against remote bundle into a temp path BEFORE moving existing vault to .bak
    let tmp_cfg = state.app_dir.join(format!("vault_tmp_{}.json", Uuid::new_v4()));
    let dek = match crypto::restore_vault_from_bundle(
        &tmp_cfg,
        bundle,
        &secret,
        use_recovery_key,
        new_password.as_deref(),
    ) {
        Ok(d) => d,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_cfg);
            return Err(e);
        }
    };

    if cfg_path.exists() {
        {
            let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
            *db_guard = None;
            let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
            if let Some(mut old) = dek_guard.take() {
                crypto::zeroize_slice(&mut old);
            }
        }
        crypto::clear_dek_from_keyring();
        let ts = chrono::Utc::now().timestamp_millis();
        let _ = std::fs::rename(&cfg_path, state.app_dir.join(format!("vault.json.bak_{ts}")));
        if db_path.exists() {
            let _ = std::fs::rename(&db_path, state.app_dir.join(format!("mystreaks.db.bak_{ts}")));
        }
    }
    std::fs::rename(&tmp_cfg, &cfg_path)
        .map_err(|e| format!("Falha ao ativar novo cofre: {e}"))?;

    let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
    sync_client::save_restored_session(
        &conn,
        &pending.server_url,
        &pending.google_client_id,
        &pending.auth,
        &pending.auth_type,
        &pending.device_name,
    )?;
    if use_recovery_key && new_password.is_some() {
        upload_key_bundle_or_queue(&conn, &cfg_path);
    }

    {
        let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
        *db_guard = Some(conn);
        let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        *dek_guard = Some(dek);
        let mut p_guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        *p_guard = None;
        if let Ok(mut paused) = state.pause_auto_sync.lock() {
            *paused = false;
        }
    }
    let _ = mark_welcome_done(&state.app_dir);
    Ok(())
}

#[tauri::command]
pub fn complete_bootstrap_existing_vault(
    state: State<'_, AppState>,
    password: Option<String>,
) -> Result<SyncConfigDto, String> {
    let cfg_path = vault_config_path(&state.app_dir);
    let pending = {
        let guard = state.pending_auth.lock().map_err(|e| e.to_string())?;
        guard.clone().ok_or("Sessão de autenticação pendente não encontrada.")?
    };

    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    if db_guard.is_none() {
        let pw = password
            .filter(|s| !s.is_empty())
            .ok_or("UNLOCK_REQUIRED")?;
        let dek = crypto::unlock_with_password(&cfg_path, &pw)?;
        let conn = db::open_encrypted_db(&db_file_path(&state.app_dir), &dek)?;
        *db_guard = Some(conn);
        *dek_guard = Some(dek);
    }

    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::save_restored_session(
        conn,
        &pending.server_url,
        &pending.google_client_id,
        &pending.auth,
        &pending.auth_type,
        &pending.device_name,
    )?;
    clear_pending_logout(&state.app_dir);
    sync_client::ensure_or_upload_key_bundle(conn, &cfg_path)?;
    if let Ok(mut p_guard) = state.pending_auth.lock() {
        *p_guard = None;
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = false;
    }
    let _ = mark_welcome_done(&state.app_dir);
    Ok(sync_client::get_sync_config(conn))
}

#[tauri::command]
pub async fn login_or_register_local_sync(
    state: State<'_, AppState>,
    server_url: String,
    username: String,
    password: String,
    is_register: bool,
    device_name: String,
) -> Result<SyncConfigDto, String> {
    let s_url = server_url.clone();
    let dev = device_name.clone();
    // Run network auth inside blocking task first, without holding DB lock
    let pending = tauri::async_runtime::spawn_blocking(move || {
        sync_client::bootstrap_auth_local(&s_url, &username, &password, is_register, &dev)
    })
    .await
    .map_err(|e| format!("Erro de ligação ao servidor: {e}"))??;

    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::save_restored_session(
        conn,
        &pending.server_url,
        "",
        &pending.auth,
        "local",
        &pending.device_name,
    )?;
    save_last_server_url(&state.app_dir, &pending.server_url);
    let cfg_path = vault_config_path(&state.app_dir);
    sync_client::ensure_or_upload_key_bundle(conn, &cfg_path)?;
    let _ = mark_welcome_done(&state.app_dir);
    Ok(sync_client::get_sync_config(conn))
}

#[tauri::command]
pub fn adopt_server_key_bundle(
    app: AppHandle,
    state: State<'_, AppState>,
    secret: String,
    use_recovery_key: bool,
    new_password: Option<String>,
) -> Result<SyncResultDto, String> {
    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        let cfg_path = vault_config_path(&state.app_dir);
        let new_dek = sync_client::adopt_server_key_bundle(
            conn,
            &cfg_path,
            &secret,
            use_recovery_key,
            new_password.as_deref(),
        )?;
        let mut dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        *dek_guard = Some(new_dek);
    }
    sync_client::sync_now_state(&app, &state)
}

#[tauri::command]
pub fn delete_server_account(state: State<'_, AppState>) -> Result<(), String> {
    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::delete_server_account(conn)?;
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = false;
    }
    let _ = clear_welcome_done(&state.app_dir);
    Ok(())
}

#[tauri::command]
pub fn logout_sync(state: State<'_, AppState>) -> Result<(), String> {
    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        if let Some(conn) = db_guard.as_ref() {
            let _ = sync_client::logout_sync(conn);
            clear_pending_logout(&state.app_dir);
        } else {
            let _ = std::fs::create_dir_all(&state.app_dir);
            let _ = std::fs::write(pending_logout_path(&state.app_dir), "1");
        }
    }
    if let Ok(mut pending) = state.pending_auth.lock() {
        *pending = None;
    }
    if let Ok(mut paused) = state.pause_auto_sync.lock() {
        *paused = false;
    }
    let _ = clear_welcome_done(&state.app_dir);
    Ok(())
}

#[tauri::command]
pub fn reorder_entities(
    app: AppHandle,
    state: State<'_, AppState>,
    entity_type: String,
    ordered_sync_ids: Vec<String>,
) -> Result<(), String> {
    let table = match entity_type.as_str() {
        "streak" => "streaks",
        "task" => "tasks",
        "list" => "lists",
        _ => return Err("Tipo de entidade inválido para reordenar.".into()),
    };
    let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
    let now = chrono::Utc::now().timestamp_millis();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let sql = format!(
        "UPDATE {table} SET order_index = ?1, updated_at = ?2, is_dirty = 1 WHERE sync_id = ?3 AND deleted_at IS NULL"
    );
    for (idx, sync_id) in ordered_sync_ids.iter().enumerate() {
        tx.execute(&sql, params![idx as i32, now, sync_id])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    drop(db_guard);
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn set_app_language(
    app: AppHandle,
    state: State<'_, AppState>,
    lang: String,
) -> Result<(), String> {
    let normalized = match lang.trim().to_lowercase().as_str() {
        "pt" | "en" | "es" | "it" | "de" | "tr" => lang.trim().to_lowercase(),
        _ => "pt".to_string(),
    };
    if let Ok(mut guard) = state.language.lock() {
        *guard = normalized.clone();
    }
    let _ = std::fs::create_dir_all(&state.app_dir);
    std::fs::write(language_path(&state.app_dir), &normalized).map_err(|e| e.to_string())?;
    crate::tray::update_tray_language(&app, &normalized);
    Ok(())
}

#[tauri::command]
pub fn get_sync_preview(state: State<'_, AppState>) -> Result<SyncPreviewDto, String> {
    sync_client::get_sync_preview_state(&state)
}

#[tauri::command]
pub fn sync_now(app: AppHandle, state: State<'_, AppState>) -> Result<SyncResultDto, String> {
    sync_client::sync_now_state(&app, &state)
}

#[tauri::command]
pub fn sync_now_with_options(
    app: AppHandle,
    state: State<'_, AppState>,
    force_overwrite_older: bool,
) -> Result<SyncResultDto, String> {
    sync_client::sync_now_state_with_options(&app, &state, false, force_overwrite_older)
}

#[tauri::command]
pub fn list_local_checkpoints(state: State<'_, AppState>) -> Result<Vec<LocalCheckpointDto>, String> {
    sync_client::list_local_checkpoints(&state.app_dir)
}

#[tauri::command]
pub fn create_local_checkpoint(
    state: State<'_, AppState>,
    reason: Option<String>,
) -> Result<LocalCheckpointDto, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    let dek = dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
    sync_client::save_local_checkpoint(
        &state.app_dir,
        conn,
        dek,
        reason.as_deref().unwrap_or("Ponto de restauro manual"),
    )
}

#[tauri::command]
pub fn restore_local_checkpoint(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<ImportSummary, String> {
    let sum = {
        let mut db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_mut().ok_or("Cofre bloqueado.")?;
        let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        let dek = dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
        sync_client::restore_local_checkpoint(&state.app_dir, conn, dek, &id)?
    };
    sync_client::schedule_debounced_sync(app);
    Ok(sum)
}

#[tauri::command]
pub fn get_sync_conflicts(state: State<'_, AppState>) -> Result<Vec<SyncConflictDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::get_sync_conflicts(conn)
}

#[tauri::command]
pub fn resolve_sync_conflicts(
    app: AppHandle,
    state: State<'_, AppState>,
    accepted_ids: Vec<i64>,
    rejected_ids: Vec<i64>,
    merged_streak_ids: Option<Vec<i64>>,
) -> Result<(), String> {
    {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        sync_client::resolve_sync_conflicts(
            conn,
            accepted_ids,
            rejected_ids,
            merged_streak_ids.unwrap_or_default(),
        )?;
    }
    sync_client::schedule_debounced_sync(app);
    Ok(())
}

#[tauri::command]
pub fn list_devices(state: State<'_, AppState>) -> Result<Vec<DeviceDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::list_devices(conn)
}

#[tauri::command]
pub fn revoke_device(state: State<'_, AppState>, device_id: String) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::revoke_device(conn, &device_id)
}

#[tauri::command]
pub fn get_server_backup_status(state: State<'_, AppState>) -> Result<Vec<BackupSlotDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::get_server_backup_status(conn)
}

#[tauri::command]
pub fn trigger_server_backup(state: State<'_, AppState>) -> Result<(), String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    sync_client::trigger_server_backup(conn)
}

#[tauri::command]
pub fn restore_server_backup_slot(
    state: State<'_, AppState>,
    slot: i32,
) -> Result<usize, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
    let dek = dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
    sync_client::restore_server_backup_slot(conn, dek, slot)
}

#[tauri::command]
pub fn get_app_logs(state: State<'_, AppState>) -> Result<Vec<AppLogDto>, String> {
    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
    let mut stmt = conn
        .prepare("SELECT sync_id, type, message, created_at FROM app_logs ORDER BY created_at DESC LIMIT 200")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AppLogDto {
                sync_id: r.get(0)?,
                log_type: r.get(1)?,
                message: r.get(2)?,
                created_at: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn compute_max_streak_ever(completed_dates: &[i64], streak_type: &str) -> i32 {
    if completed_dates.is_empty() {
        return 0;
    }
    let mut periods: Vec<NaiveDate> = completed_dates
        .iter()
        .filter_map(|ms| Local.timestamp_millis_opt(*ms).single())
        .map(|dt| period_start(dt.date_naive(), streak_type))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    periods.sort();

    let mut max_s = 0;
    let mut cur_s = 0;
    let mut prev: Option<NaiveDate> = None;

    for p in periods {
        if let Some(pr) = prev {
            if prev_period(p, streak_type) == pr {
                cur_s += 1;
            } else {
                cur_s = 1;
            }
        } else {
            cur_s = 1;
        }
        if cur_s > max_s {
            max_s = cur_s;
        }
        prev = Some(p);
    }
    max_s
}

#[tauri::command]
pub fn get_medals(state: State<'_, AppState>) -> Result<Vec<MedalDto>, String> {
    use chrono::{Timelike, Weekday};

    let db_guard = state.db.lock().map_err(|e| e.to_string())?;
    let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;

    let mut max_streak_ever = 0;
    let mut best_streak_name: Option<String> = None;

    {
        let mut stmt = conn
            .prepare("SELECT name, type, completed_dates_json FROM streaks WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for (name, stype, json) in rows.flatten() {
            let dates: Vec<i64> = serde_json::from_str(&json).unwrap_or_default();
            let best = compute_max_streak_ever(&dates, &stype);
            if best > max_streak_ever {
                max_streak_ever = best;
                best_streak_name = Some(name);
            }
        }
    }

    let mut completed_count = 0usize;
    let mut first_task_name: Option<String> = None;
    let mut complex_task_name: Option<String> = None;
    let mut madrugador_name: Option<String> = None;
    let mut coruja_name: Option<String> = None;
    let mut fds_name: Option<String> = None;

    {
        let mut stmt = conn
            .prepare(
                "SELECT t.sync_id, t.name, t.is_completed, t.completion_date,
                        COALESCE(sc.cnt, 0)
                 FROM tasks t
                 LEFT JOIN (
                     SELECT task_sync_id, COUNT(*) AS cnt
                     FROM subtasks
                     WHERE deleted_at IS NULL
                     GROUP BY task_sync_id
                 ) sc ON sc.task_sync_id = t.sync_id
                 WHERE t.deleted_at IS NULL
                 ORDER BY t.completion_date ASC, t.id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(1)?,
                    r.get::<_, i32>(2)? != 0,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for (name, is_completed, comp_date, sub_count) in rows.flatten() {
            if sub_count >= 5 && complex_task_name.is_none() {
                complex_task_name = Some(name.clone());
            }
            if is_completed {
                completed_count += 1;
                if first_task_name.is_none() {
                    first_task_name = Some(name.clone());
                }
                if let Some(ms) = comp_date {
                    if let Some(dt) = Local.timestamp_millis_opt(ms).single() {
                        let hr = dt.hour();
                        let wd = dt.weekday();
                        if hr < 8 && madrugador_name.is_none() {
                            madrugador_name = Some(name.clone());
                        }
                        if (hr >= 22 || hr < 5) && coruja_name.is_none() {
                            coruja_name = Some(name.clone());
                        }
                        if (wd == Weekday::Sat || wd == Weekday::Sun) && fds_name.is_none() {
                            fds_name = Some(name.clone());
                        }
                    }
                }
            }
        }
    }

    let total_tags: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT LOWER(name)) FROM tags WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    Ok(vec![
        MedalDto { title: "A Faísca".into(), description: "3 períodos seguidos".into(), icon: "🔥".into(), unlocked: max_streak_ever >= 3, detail: best_streak_name.clone() },
        MedalDto { title: "A Fogueira".into(), description: "7 períodos seguidos".into(), icon: "⛺".into(), unlocked: max_streak_ever >= 7, detail: best_streak_name.clone() },
        MedalDto { title: "O Vulcão".into(), description: "30 períodos seguidos".into(), icon: "🌋".into(), unlocked: max_streak_ever >= 30, detail: best_streak_name.clone() },
        MedalDto { title: "Lenda Viva".into(), description: "100 períodos seguidos".into(), icon: "👑".into(), unlocked: max_streak_ever >= 100, detail: best_streak_name },
        MedalDto { title: "Primeiro Passo".into(), description: "1ª tarefa concluída".into(), icon: "🌱".into(), unlocked: completed_count >= 1, detail: first_task_name },
        MedalDto { title: "A Máquina".into(), description: "50 tarefas concluídas".into(), icon: "⚙️".into(), unlocked: completed_count >= 50, detail: None },
        MedalDto { title: "Perfeccionista".into(), description: "Tarefa com 5+ passos".into(), icon: "🧩".into(), unlocked: complex_task_name.is_some(), detail: complex_task_name },
        MedalDto { title: "Mestre da Organização".into(), description: "Usar 3+ Tags".into(), icon: "🎨".into(), unlocked: total_tags >= 3, detail: None },
        MedalDto { title: "O Madrugador".into(), description: "Tarefa antes das 8h".into(), icon: "🌅".into(), unlocked: madrugador_name.is_some(), detail: madrugador_name },
        MedalDto { title: "A Coruja".into(), description: "Tarefa na última hora".into(), icon: "🦉".into(), unlocked: coruja_name.is_some(), detail: coruja_name },
        MedalDto { title: "Fim de Semana".into(), description: "Concluir ao Sáb/Dom".into(), icon: "🦸‍♂️".into(), unlocked: fds_name.is_some(), detail: fds_name },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streak_metrics_daily_consecutive_and_broken() {
        let now = Local::now();
        let today_ms = now.timestamp_millis();
        let yesterday_ms = (now - Duration::days(1)).timestamp_millis();
        let two_days_ago_ms = (now - Duration::days(2)).timestamp_millis();
        let four_days_ago_ms = (now - Duration::days(4)).timestamp_millis();

        // Today + yesterday + 2 days ago => 3, completed today
        let (cnt, done) = compute_streak_metrics(&[today_ms, yesterday_ms, two_days_ago_ms], "D");
        assert_eq!(cnt, 3);
        assert!(done);

        // Yesterday + 2 days ago (not today yet) => 2, not completed today
        let (cnt2, done2) = compute_streak_metrics(&[yesterday_ms, two_days_ago_ms], "D");
        assert_eq!(cnt2, 2);
        assert!(!done2);

        // 4 days ago only => broken (0)
        let (cnt3, done3) = compute_streak_metrics(&[four_days_ago_ms], "D");
        assert_eq!(cnt3, 0);
        assert!(!done3);
    }

    #[test]
    fn streak_metrics_weekly_deduplicates_same_week() {
        let now = Local::now();
        let this_week = now.timestamp_millis();
        let last_week = (now - Duration::weeks(1)).timestamp_millis();
        let (cnt, done) = compute_streak_metrics(&[this_week, this_week, last_week], "S");
        assert_eq!(cnt, 2);
        assert!(done);
    }

    #[test]
    fn welcome_markers_and_saved_language_persist_cleanly() {
        let dir = std::env::temp_dir().join(format!("mystreaks_cmd_test_{}", Uuid::new_v4()));
        assert_eq!(load_saved_language(&dir), "pt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(language_path(&dir), "de").unwrap();
        assert_eq!(load_saved_language(&dir), "de");
        std::fs::write(language_path(&dir), "invalid").unwrap();
        assert_eq!(load_saved_language(&dir), "pt");

        clear_welcome_done(&dir).unwrap();
        assert!(force_welcome_path(&dir).exists());
        mark_welcome_done(&dir).unwrap();
        assert!(welcome_done_path(&dir).exists());
        assert!(!force_welcome_path(&dir).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
