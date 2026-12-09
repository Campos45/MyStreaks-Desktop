use crate::commands::AppState;
use crate::crypto::{self, VaultConfig};
use reqwest::blocking::Client;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

#[derive(Serialize, Deserialize, Clone)]
pub struct SyncConfigDto {
    pub server_url: String,
    pub google_client_id: String,
    pub email: Option<String>,
    pub last_revision: i64,
    pub is_authenticated: bool,
}

#[derive(Serialize, Clone)]
pub struct SyncResultDto {
    pub pushed: usize,
    pub pulled: usize,
    pub conflicts_created: usize,
    pub latest_revision: i64,
}

#[derive(Serialize)]
pub struct SyncConflictDto {
    pub id: i64,
    pub entity_type: String,
    pub entity_sync_id: String,
    pub field_name: String,
    pub description: String,
    pub local_value: Option<String>,
    pub remote_value: Option<String>,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSlotDto {
    pub slot: i32,
    pub exists: bool,
    pub size_bytes: i64,
    pub sha256_valid: bool,
    pub modified_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PushRecord<'a> {
    entity_type: &'a str,
    sync_id: &'a str,
    base_revision: i64,
    ciphertext_b64: String,
    updated_at: i64,
    deleted_at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PushResponse {
    applied: Vec<AppliedItem>,
    conflicts: Vec<ConflictItem>,
    latest_revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppliedItem {
    entity_type: String,
    sync_id: String,
    new_revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConflictItem {
    entity_type: String,
    sync_id: String,
    server_revision: i64,
    remote_ciphertext_b64: String,
    remote_updated_at: i64,
    remote_deleted_at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullResponse {
    records: Vec<PullItem>,
    latest_revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullItem {
    entity_type: String,
    sync_id: String,
    revision: i64,
    ciphertext_b64: String,
    updated_at: i64,
    deleted_at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub email: String,
}

#[derive(Deserialize)]
struct BackupStatusResp {
    slots: Vec<BackupSlotDto>,
}

fn get_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM sync_meta WHERE key = ?1",
        params![key],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO sync_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_sync_config(conn: &Connection) -> SyncConfigDto {
    let server_url = get_meta(conn, "server_url").unwrap_or_default();
    let google_client_id = get_meta(conn, "google_client_id").unwrap_or_default();
    let email = get_meta(conn, "email");
    let last_revision = get_meta(conn, "last_revision")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);
    let is_authenticated = get_meta(conn, "refresh_token").is_some();
    SyncConfigDto {
        server_url,
        google_client_id,
        email,
        last_revision,
        is_authenticated,
    }
}

pub fn save_server_url(conn: &Connection, server_url: &str) -> Result<(), String> {
    let normalized = server_url.trim().trim_end_matches('/');
    set_meta(conn, "server_url", normalized)
}

pub fn save_oauth_client_id(conn: &Connection, client_id: &str) -> Result<(), String> {
    set_meta(conn, "google_client_id", client_id.trim())
}

pub fn logout_sync(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "DELETE FROM sync_meta WHERE key IN ('access_token', 'refresh_token', 'email')",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn auth_with_google_token(
    conn: &Connection,
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<SyncConfigDto, String> {
    let base = server_url.trim().trim_end_matches('/');
    set_meta(conn, "server_url", base)?;

    let client = Client::new();
    let resp = client
        .post(format!("{base}/auth/google"))
        .json(&serde_json::json!({
            "idToken": id_token.trim(),
            "deviceName": device_name
        }))
        .send()
        .map_err(|e| format!("Erro de ligação ao servidor Tailscale: {e}"))?;

    if !resp.status().is_success() {
        let txt = resp.text().unwrap_or_default();
        return Err(format!("Falha na autenticação: {txt}"));
    }

    let auth: AuthResponse = resp.json().map_err(|e| e.to_string())?;
    set_meta(conn, "access_token", &auth.access_token)?;
    set_meta(conn, "refresh_token", &auth.refresh_token)?;
    set_meta(conn, "email", &auth.email)?;

    Ok(get_sync_config(conn))
}

pub fn upload_key_bundle(conn: &Connection, cfg_path: &Path) -> Result<(), String> {
    let base = match get_meta(conn, "server_url") {
        Some(u) if !u.is_empty() => u,
        _ => return Ok(()),
    };
    let mut token = match get_meta(conn, "access_token") {
        Some(t) if !t.is_empty() => t,
        _ => return Ok(()),
    };
    let cfg = crypto::read_vault_config(cfg_path)?;
    let client = Client::new();
    let mut resp = client
        .put(format!("{base}/auth/key-bundle"))
        .bearer_auth(&token)
        .json(&cfg)
        .send()
        .map_err(|e| format!("Erro ao enviar key-bundle: {e}"))?;

    if resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        resp = client
            .put(format!("{base}/auth/key-bundle"))
            .bearer_auth(&token)
            .json(&cfg)
            .send()
            .map_err(|e| format!("Erro ao enviar key-bundle: {e}"))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Falha ao guardar key-bundle: {}", resp.text().unwrap_or_default()));
    }
    Ok(())
}

pub fn authenticate_and_fetch_bundle(
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<(AuthResponse, VaultConfig), String> {
    let base = server_url.trim().trim_end_matches('/');
    let client = Client::new();
    let auth_resp = client
        .post(format!("{base}/auth/google"))
        .json(&serde_json::json!({
            "idToken": id_token.trim(),
            "deviceName": device_name
        }))
        .send()
        .map_err(|e| format!("Erro de ligação ao servidor Tailscale: {e}"))?;

    if !auth_resp.status().is_success() {
        return Err(format!("Falha na autenticação: {}", auth_resp.text().unwrap_or_default()));
    }
    let auth: AuthResponse = auth_resp.json().map_err(|e| e.to_string())?;

    let bundle_resp = client
        .get(format!("{base}/auth/key-bundle"))
        .bearer_auth(&auth.access_token)
        .send()
        .map_err(|e| format!("Erro ao obter key-bundle do servidor: {e}"))?;

    if !bundle_resp.status().is_success() {
        return Err("Nenhum cofre encontrado neste servidor para esta conta Google.".into());
    }
    let bundle: VaultConfig = bundle_resp.json().map_err(|e| e.to_string())?;
    Ok((auth, bundle))
}

pub fn save_restored_session(
    conn: &Connection,
    server_url: &str,
    google_client_id: &str,
    auth: &AuthResponse,
) -> Result<(), String> {
    let base = server_url.trim().trim_end_matches('/');
    set_meta(conn, "server_url", base)?;
    set_meta(conn, "google_client_id", google_client_id.trim())?;
    set_meta(conn, "access_token", &auth.access_token)?;
    set_meta(conn, "refresh_token", &auth.refresh_token)?;
    set_meta(conn, "email", &auth.email)?;
    Ok(())
}

fn refresh_access_token(conn: &Connection, base: &str) -> Result<String, String> {
    let refresh = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;
    let client = Client::new();
    let resp = client
        .post(format!("{base}/auth/refresh"))
        .json(&serde_json::json!({ "refreshToken": refresh }))
        .send()
        .map_err(|e| format!("Erro ao renovar token: {e}"))?;

    if !resp.status().is_success() {
        return Err("Sessão expirada — faz login novamente.".into());
    }
    let auth: AuthResponse = resp.json().map_err(|e| e.to_string())?;
    set_meta(conn, "access_token", &auth.access_token)?;
    set_meta(conn, "refresh_token", &auth.refresh_token)?;
    Ok(auth.access_token)
}

fn table_for_entity(entity_type: &str) -> Result<&'static str, String> {
    match entity_type {
        "streak" => Ok("streaks"),
        "task" => Ok("tasks"),
        "list" => Ok("lists"),
        "tag" => Ok("tags"),
        "diary" => Ok("diary_entries"),
        _ => Err(format!("Tipo de entidade desconhecido: {entity_type}")),
    }
}

fn read_local_entity_json(
    conn: &Connection,
    entity_type: &str,
    sync_id: &str,
) -> Result<Option<(Value, i64, Option<i64>, i64)>, String> {
    match entity_type {
        "streak" => {
            let mut stmt = conn
                .prepare(
                    "SELECT name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json, history_json, updated_at, deleted_at, base_revision
                     FROM streaks WHERE sync_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query_map(params![sync_id], |r| {
                    let v = serde_json::json!({
                        "sync_id": sync_id,
                        "name": r.get::<_, String>(0)?,
                        "type": r.get::<_, String>(1)?,
                        "is_archived": r.get::<_, i32>(2)? != 0,
                        "order_index": r.get::<_, i32>(3)?,
                        "remind_hour": r.get::<_, Option<i32>>(4)?,
                        "remind_minute": r.get::<_, Option<i32>>(5)?,
                        "tag": r.get::<_, Option<String>>(6)?,
                        "completed_dates_json": r.get::<_, String>(7)?,
                        "notify_days_json": r.get::<_, String>(8)?,
                        "history_json": r.get::<_, String>(9)?,
                    });
                    Ok((v, r.get::<_, i64>(10)?, r.get::<_, Option<i64>>(11)?, r.get::<_, i64>(12)?))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.next().transpose().map_err(|e| e.to_string())?)
        }
        "task" => {
            let mut stmt = conn
                .prepare(
                    "SELECT name, is_completed, completion_date, priority, tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, updated_at, deleted_at, base_revision
                     FROM tasks WHERE sync_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query_map(params![sync_id], |r| {
                    let v = serde_json::json!({
                        "sync_id": sync_id,
                        "name": r.get::<_, String>(0)?,
                        "is_completed": r.get::<_, i32>(1)? != 0,
                        "completion_date": r.get::<_, Option<i64>>(2)?,
                        "priority": r.get::<_, i32>(3)?,
                        "tag": r.get::<_, Option<String>>(4)?,
                        "order_index": r.get::<_, i32>(5)?,
                        "notes": r.get::<_, Option<String>>(6)?,
                        "due_date": r.get::<_, Option<i64>>(7)?,
                        "end_date": r.get::<_, Option<i64>>(8)?,
                        "reminder_minutes_before": r.get::<_, Option<i32>>(9)?,
                        "recurrence_id": r.get::<_, Option<String>>(10)?,
                        "is_archived": r.get::<_, i32>(11)? != 0,
                        "completion_note": r.get::<_, Option<String>>(12)?,
                    });
                    Ok((v, r.get::<_, i64>(13)?, r.get::<_, Option<i64>>(14)?, r.get::<_, i64>(15)?))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.next().transpose().map_err(|e| e.to_string())?)
        }
        "list" => {
            let mut stmt = conn
                .prepare(
                    "SELECT name, content, tag, background_color, is_pinned, order_index, is_archived, updated_at, deleted_at, base_revision
                     FROM lists WHERE sync_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query_map(params![sync_id], |r| {
                    let v = serde_json::json!({
                        "sync_id": sync_id,
                        "name": r.get::<_, String>(0)?,
                        "content": r.get::<_, String>(1)?,
                        "tag": r.get::<_, Option<String>>(2)?,
                        "background_color": r.get::<_, Option<String>>(3)?,
                        "is_pinned": r.get::<_, i32>(4)? != 0,
                        "order_index": r.get::<_, i32>(5)?,
                        "is_archived": r.get::<_, i32>(6)? != 0,
                    });
                    Ok((v, r.get::<_, i64>(7)?, r.get::<_, Option<i64>>(8)?, r.get::<_, i64>(9)?))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.next().transpose().map_err(|e| e.to_string())?)
        }
        "tag" => {
            let mut stmt = conn
                .prepare(
                    "SELECT name, color, type, updated_at, deleted_at, base_revision
                     FROM tags WHERE sync_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query_map(params![sync_id], |r| {
                    let v = serde_json::json!({
                        "sync_id": sync_id,
                        "name": r.get::<_, String>(0)?,
                        "color": r.get::<_, String>(1)?,
                        "type": r.get::<_, String>(2)?,
                    });
                    Ok((v, r.get::<_, i64>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, i64>(5)?))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.next().transpose().map_err(|e| e.to_string())?)
        }
        "diary" => {
            let mut stmt = conn
                .prepare(
                    "SELECT date_iso, content, mood, updated_at, deleted_at, base_revision
                     FROM diary_entries WHERE sync_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query_map(params![sync_id], |r| {
                    let v = serde_json::json!({
                        "sync_id": sync_id,
                        "date_iso": r.get::<_, String>(0)?,
                        "content": r.get::<_, String>(1)?,
                        "mood": r.get::<_, Option<String>>(2)?,
                    });
                    Ok((v, r.get::<_, i64>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, i64>(5)?))
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.next().transpose().map_err(|e| e.to_string())?)
        }
        _ => Err(format!("Unsupported entity_type: {entity_type}")),
    }
}

fn apply_remote_entity_json(
    conn: &Connection,
    entity_type: &str,
    sync_id: &str,
    v: &Value,
    revision: i64,
    updated_at: i64,
    deleted_at: Option<i64>,
) -> Result<(), String> {
    match entity_type {
        "streak" => {
            conn.execute(
                "INSERT INTO streaks (sync_id, name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json, history_json, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, type = excluded.type, is_archived = excluded.is_archived,
                    order_index = excluded.order_index, remind_hour = excluded.remind_hour,
                    remind_minute = excluded.remind_minute, tag = excluded.tag,
                    completed_dates_json = excluded.completed_dates_json, notify_days_json = excluded.notify_days_json,
                    history_json = excluded.history_json, updated_at = excluded.updated_at,
                    deleted_at = excluded.deleted_at, base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    v["name"].as_str().unwrap_or(""),
                    v["type"].as_str().unwrap_or("D"),
                    v["is_archived"].as_bool().unwrap_or(false) as i32,
                    v["order_index"].as_i64().unwrap_or(0) as i32,
                    v["remind_hour"].as_i64().map(|x| x as i32),
                    v["remind_minute"].as_i64().map(|x| x as i32),
                    v["tag"].as_str(),
                    v["completed_dates_json"].as_str().unwrap_or("[]"),
                    v["notify_days_json"].as_str().unwrap_or("[]"),
                    v["history_json"].as_str().unwrap_or("[]"),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "task" => {
            conn.execute(
                "INSERT INTO tasks (sync_id, name, is_completed, completion_date, priority, tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, is_completed = excluded.is_completed,
                    completion_date = excluded.completion_date, priority = excluded.priority,
                    tag = excluded.tag, order_index = excluded.order_index, notes = excluded.notes,
                    due_date = excluded.due_date, end_date = excluded.end_date,
                    reminder_minutes_before = excluded.reminder_minutes_before, recurrence_id = excluded.recurrence_id,
                    is_archived = excluded.is_archived, completion_note = excluded.completion_note,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    v["name"].as_str().unwrap_or(""),
                    v["is_completed"].as_bool().unwrap_or(false) as i32,
                    v["completion_date"].as_i64(),
                    v["priority"].as_i64().unwrap_or(3) as i32,
                    v["tag"].as_str(),
                    v["order_index"].as_i64().unwrap_or(0) as i32,
                    v["notes"].as_str(),
                    v["due_date"].as_i64(),
                    v["end_date"].as_i64(),
                    v["reminder_minutes_before"].as_i64().map(|x| x as i32),
                    v["recurrence_id"].as_str(),
                    v["is_archived"].as_bool().unwrap_or(false) as i32,
                    v["completion_note"].as_str(),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "list" => {
            conn.execute(
                "INSERT INTO lists (sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, content = excluded.content, tag = excluded.tag,
                    background_color = excluded.background_color, is_pinned = excluded.is_pinned,
                    order_index = excluded.order_index, is_archived = excluded.is_archived,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    v["name"].as_str().unwrap_or("Sem título"),
                    v["content"].as_str().unwrap_or(""),
                    v["tag"].as_str(),
                    v["background_color"].as_str(),
                    v["is_pinned"].as_bool().unwrap_or(false) as i32,
                    v["order_index"].as_i64().unwrap_or(0) as i32,
                    v["is_archived"].as_bool().unwrap_or(false) as i32,
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "tag" => {
            conn.execute(
                "INSERT INTO tags (sync_id, name, color, type, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, color = excluded.color, type = excluded.type,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    v["name"].as_str().unwrap_or(""),
                    v["color"].as_str().unwrap_or("#757575"),
                    v["type"].as_str().unwrap_or("S"),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "diary" => {
            conn.execute(
                "INSERT INTO diary_entries (sync_id, date_iso, content, mood, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    content = excluded.content, mood = excluded.mood,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    v["date_iso"].as_str().unwrap_or("1970-01-01"),
                    v["content"].as_str().unwrap_or(""),
                    v["mood"].as_str(),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    Ok(())
}

pub fn sync_now(app: &AppHandle, conn: &Connection, dek: &[u8; 32]) -> Result<SyncResultDto, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    if base.is_empty() {
        return Err("URL do servidor não configurado.".into());
    }
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let client = Client::new();

    // 1. Collect all dirty entities
    let mut push_items: Vec<(String, String, i64, String, i64, Option<i64>)> = Vec::new();
    for entity_type in ["streak", "task", "list", "tag", "diary"] {
        let table = table_for_entity(entity_type)?;
        let mut stmt = conn
            .prepare(&format!("SELECT sync_id FROM {table} WHERE is_dirty = 1"))
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        for sync_id in ids {
            if let Some((val, updated_at, deleted_at, base_rev)) =
                read_local_entity_json(conn, entity_type, &sync_id)?
            {
                let cipher = crypto::encrypt_e2ee_payload(dek, &val.to_string())?;
                push_items.push((
                    entity_type.to_string(),
                    sync_id,
                    base_rev,
                    cipher,
                    updated_at,
                    deleted_at,
                ));
            }
        }
    }

    let push_payload: Vec<PushRecord> = push_items
        .iter()
        .map(|(et, sid, brev, cip, ua, da)| PushRecord {
            entity_type: et,
            sync_id: sid,
            base_revision: *brev,
            ciphertext_b64: cip.clone(),
            updated_at: *ua,
            deleted_at: *da,
        })
        .collect();

    let mut resp = client
        .post(format!("{base}/sync/push"))
        .bearer_auth(&token)
        .json(&serde_json::json!({ "records": push_payload }))
        .send()
        .map_err(|e| format!("Erro de rede no push: {e}"))?;

    if resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        resp = client
            .post(format!("{base}/sync/push"))
            .bearer_auth(&token)
            .json(&serde_json::json!({ "records": push_payload }))
            .send()
            .map_err(|e| format!("Erro de rede no push: {e}"))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Erro no servidor (/sync/push): {}", resp.text().unwrap_or_default()));
    }

    let push_res: PushResponse = resp.json().map_err(|e| e.to_string())?;
    for a in &push_res.applied {
        let table = table_for_entity(&a.entity_type)?;
        conn.execute(
            &format!("UPDATE {table} SET base_revision = ?1, is_dirty = 0 WHERE sync_id = ?2"),
            params![a.new_revision, a.sync_id],
        )
        .map_err(|e| e.to_string())?;
    }

    let now = chrono::Utc::now().timestamp_millis();
    let mut conflicts_created = 0usize;

    for c in push_res.conflicts {
        let remote_plain = crypto::decrypt_e2ee_payload(dek, &c.remote_ciphertext_b64)?;
        let remote_val: Value = serde_json::from_str(&remote_plain).unwrap_or(Value::Null);
        let local_opt = read_local_entity_json(conn, &c.entity_type, &c.sync_id)?;
        let local_str = local_opt.map(|(v, _, _, _)| v.to_string());
        let label = remote_val["name"]
            .as_str()
            .or_else(|| remote_val["date_iso"].as_str())
            .unwrap_or(&c.sync_id);

        conn.execute(
            "INSERT INTO sync_conflicts (entity_type, entity_sync_id, field_name, description, local_value, remote_value, resolved, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
            params![
                c.entity_type,
                c.sync_id,
                format!("rev:{}", c.server_revision),
                format!("Conflito offline em {} '{}'", c.entity_type, label),
                local_str,
                serde_json::json!({
                    "entity": remote_val,
                    "revision": c.server_revision,
                    "updated_at": c.remote_updated_at,
                    "deleted_at": c.remote_deleted_at
                }).to_string(),
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        conflicts_created += 1;
    }

    // 2. Pull remote changes since last_revision
    let since_rev = get_meta(conn, "last_revision")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);

    let pull_resp = client
        .get(format!("{base}/sync/pull?since_revision={since_rev}"))
        .bearer_auth(&token)
        .send()
        .map_err(|e| format!("Erro de rede no pull: {e}"))?;

    if !pull_resp.status().is_success() {
        return Err(format!("Erro no servidor (/sync/pull): {}", pull_resp.text().unwrap_or_default()));
    }

    let pull_res: PullResponse = pull_resp.json().map_err(|e| e.to_string())?;
    let mut pulled = 0usize;

    for item in pull_res.records {
        let table = table_for_entity(&item.entity_type)?;
        let is_dirty_local: i32 = conn
            .query_row(
                &format!("SELECT is_dirty FROM {table} WHERE sync_id = ?1"),
                params![item.sync_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let remote_plain = crypto::decrypt_e2ee_payload(dek, &item.ciphertext_b64)?;
        let remote_val: Value = serde_json::from_str(&remote_plain).map_err(|e| e.to_string())?;

        if is_dirty_local == 1 {
            // Do not overwrite unpushed local changes silently — record conflict
            let local_opt = read_local_entity_json(conn, &item.entity_type, &item.sync_id)?;
            let local_str = local_opt.map(|(v, _, _, _)| v.to_string());
            let label = remote_val["name"]
                .as_str()
                .or_else(|| remote_val["date_iso"].as_str())
                .unwrap_or(&item.sync_id);
            conn.execute(
                "INSERT INTO sync_conflicts (entity_type, entity_sync_id, field_name, description, local_value, remote_value, resolved, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
                params![
                    item.entity_type,
                    item.sync_id,
                    format!("rev:{}", item.revision),
                    format!("Alteração remota vs local em {} '{}'", item.entity_type, label),
                    local_str,
                    serde_json::json!({
                        "entity": remote_val,
                        "revision": item.revision,
                        "updated_at": item.updated_at,
                        "deleted_at": item.deleted_at
                    }).to_string(),
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            conflicts_created += 1;
        } else {
            apply_remote_entity_json(
                conn,
                &item.entity_type,
                &item.sync_id,
                &remote_val,
                item.revision,
                item.updated_at,
                item.deleted_at,
            )?;
            pulled += 1;
        }
    }

    set_meta(conn, "last_revision", &pull_res.latest_revision.to_string())?;

    if conflicts_created > 0 {
        let _ = app
            .notification()
            .builder()
            .title("Conflitos de Sincronização Detetados")
            .body(format!(
                "{conflicts_created} alteração(ões) offline precisam da tua escolha manual."
            ))
            .show();
    }

    Ok(SyncResultDto {
        pushed: push_res.applied.len(),
        pulled,
        conflicts_created,
        latest_revision: pull_res.latest_revision,
    })
}

pub fn get_sync_conflicts(conn: &Connection) -> Result<Vec<SyncConflictDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, entity_type, entity_sync_id, field_name, description, local_value, remote_value, created_at
             FROM sync_conflicts WHERE resolved = 0 ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SyncConflictDto {
                id: r.get(0)?,
                entity_type: r.get(1)?,
                entity_sync_id: r.get(2)?,
                field_name: r.get(3)?,
                description: r.get(4)?,
                local_value: r.get(5)?,
                remote_value: r.get(6)?,
                created_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn resolve_sync_conflicts(
    conn: &Connection,
    accepted_ids: Vec<i64>,
    rejected_ids: Vec<i64>,
) -> Result<(), String> {
    for cid in accepted_ids {
        let row: Option<(String, String, Option<String>)> = conn
            .query_row(
                "SELECT entity_type, entity_sync_id, remote_value FROM sync_conflicts WHERE id = ?1",
                params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();

        if let Some((entity_type, sync_id, Some(remote_json))) = row {
            if let Ok(wrapper) = serde_json::from_str::<Value>(&remote_json) {
                let rev = wrapper["revision"].as_i64().unwrap_or(0);
                let ua = wrapper["updated_at"].as_i64().unwrap_or(0);
                let da = wrapper["deleted_at"].as_i64();
                apply_remote_entity_json(conn, &entity_type, &sync_id, &wrapper["entity"], rev, ua, da)?;
            }
        }
        conn.execute(
            "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
            params![cid],
        )
        .map_err(|e| e.to_string())?;
    }

    for cid in rejected_ids {
        let row: Option<(String, String, Option<String>)> = conn
            .query_row(
                "SELECT entity_type, entity_sync_id, remote_value FROM sync_conflicts WHERE id = ?1",
                params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();

        if let Some((entity_type, sync_id, Some(remote_json))) = row {
            if let Ok(wrapper) = serde_json::from_str::<Value>(&remote_json) {
                let server_rev = wrapper["revision"].as_i64().unwrap_or(0);
                let table = table_for_entity(&entity_type)?;
                conn.execute(
                    &format!("UPDATE {table} SET base_revision = ?1, is_dirty = 1 WHERE sync_id = ?2"),
                    params![server_rev, sync_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        conn.execute(
            "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
            params![cid],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

pub fn get_server_backup_status(conn: &Connection) -> Result<Vec<BackupSlotDto>, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let client = Client::new();

    let mut resp = client
        .get(format!("{base}/backup/status"))
        .bearer_auth(&token)
        .send()
        .map_err(|e| format!("Erro de rede: {e}"))?;

    if resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        resp = client
            .get(format!("{base}/backup/status"))
            .bearer_auth(&token)
            .send()
            .map_err(|e| format!("Erro de rede: {e}"))?;
    }

    let body: BackupStatusResp = resp.json().map_err(|e| e.to_string())?;
    Ok(body.slots)
}

pub fn trigger_server_backup(conn: &Connection) -> Result<(), String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let client = Client::new();

    let mut resp = client
        .post(format!("{base}/backup/run"))
        .bearer_auth(&token)
        .send()
        .map_err(|e| format!("Erro de rede: {e}"))?;

    if resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        resp = client
            .post(format!("{base}/backup/run"))
            .bearer_auth(&token)
            .send()
            .map_err(|e| format!("Erro de rede: {e}"))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Falha ao executar backup no servidor: {}", resp.text().unwrap_or_default()));
    }
    Ok(())
}

pub fn start_auto_sync_scheduler(app: AppHandle) {
    std::thread::spawn(move || {
        // Initial short delay after launch
        std::thread::sleep(std::time::Duration::from_secs(12));

        loop {
            let state = app.state::<AppState>();
            let mut sync_outcome: Option<SyncResultDto> = None;

            if let (Ok(db_guard), Ok(dek_guard)) = (state.db.lock(), state.dek.lock()) {
                if let (Some(conn), Some(dek)) = (db_guard.as_ref(), dek_guard.as_ref()) {
                    let cfg = get_sync_config(conn);
                    if cfg.is_authenticated && !cfg.server_url.is_empty() {
                        if let Ok(res) = sync_now(&app, conn, dek) {
                            sync_outcome = Some(res);
                        }
                    }
                }
            }

            if let Some(res) = sync_outcome {
                let _ = app.emit("sync-completed", res);
            }

            // Sync every 5 minutes
            std::thread::sleep(std::time::Duration::from_secs(300));
        }
    });
}
