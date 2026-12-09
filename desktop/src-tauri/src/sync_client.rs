use crate::commands::AppState;
use crate::crypto::{self, VaultConfig};
use reqwest::blocking::{Client, RequestBuilder, Response};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

fn http_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {e}"))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SyncConfigDto {
    pub server_url: String,
    pub google_client_id: String,
    pub email: Option<String>,
    pub last_revision: i64,
    pub is_authenticated: bool,
    pub key_bundle_conflict: bool,
}

#[derive(Serialize, Clone)]
pub struct SyncStatusEvent {
    pub state: String, // "ok" | "offline" | "error"
    pub message: String,
    pub timestamp: i64,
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

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceDto {
    pub id: String,
    pub device_name: String,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Deserialize)]
struct DevicesResp {
    devices: Vec<DeviceDto>,
}

fn de_i64_or_string<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    match val {
        Value::Number(n) => n
            .as_i64()
            .ok_or_else(|| serde::de::Error::custom("número inválido para i64")),
        Value::String(s) => s
            .trim()
            .parse::<i64>()
            .map_err(|e| serde::de::Error::custom(format!("string inválida para i64: {e}"))),
        _ => Err(serde::de::Error::custom("esperado número ou string para i64")),
    }
}

fn de_opt_i64_or_string<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_i64()
            .map(Some)
            .ok_or_else(|| serde::de::Error::custom("número inválido para Option<i64>")),
        Some(Value::String(s)) => {
            if s.trim().is_empty() {
                Ok(None)
            } else {
                s.trim()
                    .parse::<i64>()
                    .map(Some)
                    .map_err(|e| serde::de::Error::custom(format!("string inválida para Option<i64>: {e}")))
            }
        }
        _ => Err(serde::de::Error::custom("esperado null, número ou string")),
    }
}

#[derive(Deserialize)]
struct BackupSnapshotRecord {
    entity_type: String,
    sync_id: String,
    #[serde(deserialize_with = "de_i64_or_string")]
    revision: i64,
    ciphertext_b64: String,
    #[serde(default, deserialize_with = "de_opt_i64_or_string")]
    deleted_at: Option<i64>,
}

#[derive(Deserialize)]
struct BackupSnapshot {
    records: Vec<BackupSnapshotRecord>,
}

#[derive(Deserialize)]
struct BackupDownloadResp {
    snapshot: BackupSnapshot,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PushRecord {
    entity_type: String,
    sync_id: String,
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
    #[allow(dead_code)]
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
    #[serde(default)]
    last_returned_revision: i64,
    #[serde(default)]
    has_more: bool,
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
#[serde(rename_all = "camelCase")]
pub struct PublicAuthConfig {
    pub google_client_id: String,
    pub desktop_client_id: String,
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
    let key_bundle_conflict = get_meta(conn, "key_bundle_conflict").as_deref() == Some("1");
    SyncConfigDto {
        server_url,
        google_client_id,
        email,
        last_revision,
        is_authenticated,
        key_bundle_conflict,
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
    if let (Some(base), Some(rt)) = (
        get_meta(conn, "server_url"),
        get_meta(conn, "refresh_token"),
    ) {
        if let Ok(client) = http_client() {
            let mut req = client
                .post(format!("{base}/auth/logout"))
                .json(&serde_json::json!({ "refreshToken": rt }));
            if let Some(token) = get_meta(conn, "access_token") {
                req = req.bearer_auth(token);
            }
            let _ = req.send();
        }
    }
    conn.execute(
        "DELETE FROM sync_meta WHERE key IN ('access_token', 'refresh_token', 'email', 'key_bundle_conflict')",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn resolve_desktop_client_id(
    server_url: &str,
    override_client_id: Option<&str>,
) -> Result<String, String> {
    if let Some(cid) = override_client_id.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(cid.to_string());
    }
    let base = server_url.trim().trim_end_matches('/');
    let client = http_client()?;
    let resp = client
        .get(format!("{base}/auth/config"))
        .send()
        .map_err(|e| format!("Erro ao obter configuração OAuth do servidor: {e}"))?;
    if !resp.status().is_success() {
        return Err("Servidor não devolveu configuração OAuth (/auth/config).".into());
    }
    let cfg: PublicAuthConfig = resp.json().map_err(|e| e.to_string())?;
    let resolved = if !cfg.desktop_client_id.trim().is_empty() {
        cfg.desktop_client_id.trim().to_string()
    } else {
        cfg.google_client_id.trim().to_string()
    };
    if resolved.is_empty() {
        return Err("GOOGLE_CLIENT_ID não configurado no servidor CasaOS.".into());
    }
    Ok(resolved)
}

pub fn auth_with_google_code(
    conn: &Connection,
    server_url: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    device_name: &str,
) -> Result<SyncConfigDto, String> {
    let base = server_url.trim().trim_end_matches('/');
    set_meta(conn, "server_url", base)?;

    let client = http_client()?;
    let resp = client
        .post(format!("{base}/auth/google-code"))
        .json(&serde_json::json!({
            "code": code.trim(),
            "codeVerifier": code_verifier.trim(),
            "redirectUri": redirect_uri.trim(),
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

pub fn auth_with_google_token(
    conn: &Connection,
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<SyncConfigDto, String> {
    let base = server_url.trim().trim_end_matches('/');
    set_meta(conn, "server_url", base)?;

    let client = http_client()?;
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

/// Uploads local key-bundle ONLY if server has none or matches local; otherwise marks key_bundle_conflict = 1.
pub fn ensure_or_upload_key_bundle(conn: &Connection, cfg_path: &Path) -> Result<bool, String> {
    let base = match get_meta(conn, "server_url") {
        Some(u) if !u.is_empty() => u,
        _ => return Ok(true),
    };
    let mut token = match get_meta(conn, "access_token") {
        Some(t) if !t.is_empty() => t,
        _ => return Ok(true),
    };
    let local_cfg = crypto::read_vault_config(cfg_path)?;
    let client = http_client()?;

    let mut get_resp = client
        .get(format!("{base}/auth/key-bundle"))
        .bearer_auth(&token)
        .send()
        .map_err(|e| format!("Erro ao verificar key-bundle: {e}"))?;

    if get_resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        get_resp = client
            .get(format!("{base}/auth/key-bundle"))
            .bearer_auth(&token)
            .send()
            .map_err(|e| format!("Erro ao verificar key-bundle: {e}"))?;
    }

    if get_resp.status().is_success() {
        let remote_cfg: VaultConfig = get_resp.json().map_err(|e| e.to_string())?;
        if remote_cfg.wrapped_dek_pw_b64 != local_cfg.wrapped_dek_pw_b64
            || remote_cfg.recovery_salt_b64 != local_cfg.recovery_salt_b64
        {
            set_meta(conn, "key_bundle_conflict", "1")?;
            return Ok(false);
        }
        set_meta(conn, "key_bundle_conflict", "0")?;
        return Ok(true);
    }

    if get_resp.status().as_u16() != 404 {
        return Err(format!("Falha ao consultar key-bundle ({})", get_resp.status()));
    }

    let put_resp = client
        .put(format!("{base}/auth/key-bundle?overwrite=false"))
        .bearer_auth(&token)
        .json(&local_cfg)
        .send()
        .map_err(|e| format!("Erro ao enviar key-bundle: {e}"))?;

    if put_resp.status().as_u16() == 409 {
        set_meta(conn, "key_bundle_conflict", "1")?;
        return Ok(false);
    }
    if !put_resp.status().is_success() {
        return Err(format!("Falha ao guardar key-bundle: {}", put_resp.text().unwrap_or_default()));
    }
    set_meta(conn, "key_bundle_conflict", "0")?;
    Ok(true)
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
    let client = http_client()?;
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
    set_meta(conn, "key_bundle_conflict", "0")?;
    Ok(())
}

pub fn adopt_server_key_bundle(
    conn: &Connection,
    cfg_path: &Path,
    secret: &str,
    use_recovery_key: bool,
    new_password: Option<&str>,
) -> Result<[u8; 32], String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let client = http_client()?;

    let mut resp = client
        .get(format!("{base}/auth/key-bundle"))
        .bearer_auth(&token)
        .send()
        .map_err(|e| format!("Erro ao obter key-bundle: {e}"))?;
    if resp.status().as_u16() == 401 {
        token = refresh_access_token(conn, &base)?;
        resp = client
            .get(format!("{base}/auth/key-bundle"))
            .bearer_auth(&token)
            .send()
            .map_err(|e| format!("Erro ao obter key-bundle: {e}"))?;
    }
    if !resp.status().is_success() {
        return Err("Nenhum key-bundle encontrado no servidor.".into());
    }
    let bundle: VaultConfig = resp.json().map_err(|e| e.to_string())?;
    let dek = crypto::restore_vault_from_bundle(
        cfg_path,
        bundle,
        secret,
        use_recovery_key,
        new_password,
    )?;

    // Re-key SQLCipher DB on disk to match the canonical server DEK
    let hex_key = hex::encode(dek);
    conn.execute_batch(&format!("PRAGMA rekey = \"x'{hex_key}'\";"))
        .map_err(|e| format!("Erro ao re-encriptar base de dados local: {e}"))?;

    // Reset last_revision and mark local entities dirty so sync pulls & reconciles safely
    set_meta(conn, "last_revision", "0")?;
    set_meta(conn, "key_bundle_conflict", "0")?;
    for table in ["streaks", "tasks", "lists", "tags", "diary_entries"] {
        conn.execute(&format!("UPDATE {table} SET base_revision = 0, is_dirty = 1"), [])
            .map_err(|e| e.to_string())?;
    }
    Ok(dek)
}

pub fn authenticate_code_and_fetch_bundle(
    server_url: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    device_name: &str,
) -> Result<(AuthResponse, VaultConfig), String> {
    let base = server_url.trim().trim_end_matches('/');
    let client = http_client()?;
    let auth_resp = client
        .post(format!("{base}/auth/google-code"))
        .json(&serde_json::json!({
            "code": code.trim(),
            "codeVerifier": code_verifier.trim(),
            "redirectUri": redirect_uri.trim(),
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

pub fn authenticate_and_fetch_bundle(
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<(AuthResponse, VaultConfig), String> {
    let base = server_url.trim().trim_end_matches('/');
    let client = http_client()?;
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

fn refresh_access_token_http(base: &str, refresh_token: &str) -> Result<AuthResponse, String> {
    let client = http_client()?;
    let resp = client
        .post(format!("{base}/auth/refresh"))
        .json(&serde_json::json!({ "refreshToken": refresh_token }))
        .send()
        .map_err(|e| format!("Erro ao renovar token: {e}"))?;

    if !resp.status().is_success() {
        return Err("Sessão expirada — faz login novamente.".into());
    }
    resp.json::<AuthResponse>().map_err(|e| e.to_string())
}

fn refresh_access_token(conn: &Connection, base: &str) -> Result<String, String> {
    let refresh = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;
    let auth = refresh_access_token_http(base, &refresh)?;
    set_meta(conn, "access_token", &auth.access_token)?;
    set_meta(conn, "refresh_token", &auth.refresh_token)?;
    Ok(auth.access_token)
}

fn send_with_refresh<F>(
    base: &str,
    access_token: &mut String,
    refresh_token: &mut String,
    build_req: F,
) -> Result<(Response, Option<AuthResponse>), String>
where
    F: Fn(&Client, &str) -> RequestBuilder,
{
    let client = http_client()?;
    let resp = build_req(&client, access_token)
        .send()
        .map_err(|e| format!("Erro de rede: {e}"))?;
    if resp.status().as_u16() != 401 {
        return Ok((resp, None));
    }

    let auth = refresh_access_token_http(base, refresh_token)?;
    *access_token = auth.access_token.clone();
    *refresh_token = auth.refresh_token.clone();

    let retry_resp = build_req(&client, access_token)
        .send()
        .map_err(|e| format!("Erro de rede: {e}"))?;
    Ok((retry_resp, Some(auth)))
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
            let mut res = rows.next().transpose().map_err(|e| e.to_string())?;
            if let Some((ref mut val, _, _, _)) = res {
                let mut sub_stmt = conn
                    .prepare(
                        "SELECT sync_id, name, is_completed, order_index
                         FROM subtasks WHERE task_sync_id = ?1 AND deleted_at IS NULL ORDER BY order_index ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let subs: Vec<Value> = sub_stmt
                    .query_map(params![sync_id], |sr| {
                        Ok(serde_json::json!({
                            "sync_id": sr.get::<_, String>(0)?,
                            "name": sr.get::<_, String>(1)?,
                            "is_completed": sr.get::<_, i32>(2)? != 0,
                            "order_index": sr.get::<_, i32>(3)?,
                        }))
                    })
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .collect();
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("subtasks".to_string(), Value::Array(subs));
                }
            }
            Ok(res)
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
            let priority = (v["priority"].as_i64().unwrap_or(3) as i32).clamp(1, 5);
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
                    priority,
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

            if let Some(subs) = v["subtasks"].as_array() {
                conn.execute(
                    "UPDATE subtasks SET deleted_at = ?1, updated_at = ?1 WHERE task_sync_id = ?2",
                    params![updated_at, sync_id],
                )
                .map_err(|e| e.to_string())?;

                for (idx, s) in subs.iter().enumerate() {
                    let sname = s["name"].as_str().unwrap_or("").trim();
                    if sname.is_empty() {
                        continue;
                    }
                    let sub_sid = s["sync_id"]
                        .as_str()
                        .filter(|x| !x.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| {
                            crypto::deterministic_sync_id("subtask", &format!("{sync_id}:{idx}:{sname}"))
                        });
                    let s_done = s["is_completed"].as_bool().unwrap_or(false) as i32;
                    let s_order = s["order_index"].as_i64().unwrap_or(idx as i64) as i32;
                    conn.execute(
                        "INSERT INTO subtasks (sync_id, task_sync_id, name, is_completed, order_index, updated_at, deleted_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
                         ON CONFLICT(sync_id) DO UPDATE SET
                            name = excluded.name,
                            is_completed = excluded.is_completed,
                            order_index = excluded.order_index,
                            updated_at = excluded.updated_at,
                            deleted_at = NULL",
                        params![sub_sid, sync_id, sname, s_done, s_order, updated_at],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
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

fn upsert_conflict(
    conn: &Connection,
    entity_type: &str,
    entity_sync_id: &str,
    field_name: &str,
    description: &str,
    local_value: Option<&str>,
    remote_value: &str,
    now: i64,
) -> Result<bool, String> {
    let existing_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM sync_conflicts WHERE entity_type = ?1 AND entity_sync_id = ?2 AND resolved = 0 LIMIT 1",
            params![entity_type, entity_sync_id],
            |r| r.get(0),
        )
        .ok();

    if let Some(cid) = existing_id {
        conn.execute(
            "UPDATE sync_conflicts SET field_name = ?1, description = ?2, local_value = ?3, remote_value = ?4, created_at = ?5 WHERE id = ?6",
            params![field_name, description, local_value, remote_value, now, cid],
        )
        .map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        conn.execute(
            "INSERT INTO sync_conflicts (entity_type, entity_sync_id, field_name, description, local_value, remote_value, resolved, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
            params![entity_type, entity_sync_id, field_name, description, local_value, remote_value, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

struct SyncSnapshot {
    base: String,
    access_token: String,
    refresh_token: String,
    since_rev: i64,
    dirty_plain: HashMap<(String, String), (i64, Value, Option<i64>, i64)>, // (base_rev, json, deleted_at, updated_at)
}

fn collect_sync_snapshot(conn: &Connection) -> Result<SyncSnapshot, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    if base.is_empty() {
        return Err("URL do servidor não configurado.".into());
    }
    let access_token = get_meta(conn, "access_token").unwrap_or_default();
    let refresh_token = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;
    let since_rev = get_meta(conn, "last_revision")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);

    let mut dirty_plain = HashMap::new();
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
                dirty_plain.insert(
                    (entity_type.to_string(), sync_id),
                    (base_rev, val, deleted_at, updated_at),
                );
            }
        }
    }

    Ok(SyncSnapshot {
        base,
        access_token,
        refresh_token,
        since_rev,
        dirty_plain,
    })
}

struct DecryptedPullItem {
    entity_type: String,
    sync_id: String,
    revision: i64,
    remote_val: Value,
    updated_at: i64,
    deleted_at: Option<i64>,
}

struct DecryptedConflictItem {
    entity_type: String,
    sync_id: String,
    server_revision: i64,
    remote_val: Value,
    remote_updated_at: i64,
    remote_deleted_at: Option<i64>,
}

struct NetworkSyncOutput {
    refreshed_auth: Option<AuthResponse>,
    applied: Vec<AppliedItem>,
    push_conflicts: Vec<DecryptedConflictItem>,
    pulled_items: Vec<DecryptedPullItem>,
    final_cursor: i64,
}

fn execute_network_sync(snap: &SyncSnapshot, dek: &[u8; 32]) -> Result<NetworkSyncOutput, String> {
    let mut access_token = snap.access_token.clone();
    let mut refresh_token = snap.refresh_token.clone();
    let mut refreshed_auth: Option<AuthResponse> = None;

    if access_token.is_empty() {
        let auth = refresh_access_token_http(&snap.base, &refresh_token)?;
        access_token = auth.access_token.clone();
        refresh_token = auth.refresh_token.clone();
        refreshed_auth = Some(auth);
    }

    // 1. Encrypt dirty payloads outside DB lock
    let mut push_records: Vec<PushRecord> = Vec::with_capacity(snap.dirty_plain.len());
    for ((entity_type, sync_id), (base_rev, val, deleted_at, updated_at)) in &snap.dirty_plain {
        let cipher = crypto::encrypt_e2ee_payload(dek, &val.to_string())?;
        push_records.push(PushRecord {
            entity_type: entity_type.clone(),
            sync_id: sync_id.clone(),
            base_revision: *base_rev,
            ciphertext_b64: cipher,
            updated_at: *updated_at,
            deleted_at: *deleted_at,
        });
    }

    let mut applied_all: Vec<AppliedItem> = Vec::new();
    let mut push_conflicts: Vec<DecryptedConflictItem> = Vec::new();

    for chunk in push_records.chunks(200) {
        let chunk_vec = chunk.to_vec();
        let (resp, maybe_auth) = send_with_refresh(
            &snap.base,
            &mut access_token,
            &mut refresh_token,
            |client, tok| {
                client
                    .post(format!("{}/sync/push", snap.base))
                    .bearer_auth(tok)
                    .json(&serde_json::json!({ "records": chunk_vec }))
            },
        )?;
        if let Some(a) = maybe_auth {
            refreshed_auth = Some(a);
        }
        if !resp.status().is_success() {
            return Err(format!(
                "Erro no servidor (/sync/push): {}",
                resp.text().unwrap_or_default()
            ));
        }
        let push_res: PushResponse = resp.json().map_err(|e| e.to_string())?;
        applied_all.extend(push_res.applied);
        for c in push_res.conflicts {
            let remote_plain = crypto::decrypt_e2ee_payload(dek, &c.remote_ciphertext_b64)?;
            let remote_val: Value = serde_json::from_str(&remote_plain).unwrap_or(Value::Null);
            push_conflicts.push(DecryptedConflictItem {
                entity_type: c.entity_type,
                sync_id: c.sync_id,
                server_revision: c.server_revision,
                remote_val,
                remote_updated_at: c.remote_updated_at,
                remote_deleted_at: c.remote_deleted_at,
            });
        }
    }

    // 2. Paginated pull
    let mut cursor = snap.since_rev;
    let mut latest_rev: i64;
    let mut pulled_items: Vec<DecryptedPullItem> = Vec::new();

    loop {
        let (resp, maybe_auth) = send_with_refresh(
            &snap.base,
            &mut access_token,
            &mut refresh_token,
            |client, tok| {
                client
                    .get(format!("{}/sync/pull?since_revision={cursor}&limit=200", snap.base))
                    .bearer_auth(tok)
            },
        )?;
        if let Some(a) = maybe_auth {
            refreshed_auth = Some(a);
        }
        if !resp.status().is_success() {
            return Err(format!(
                "Erro no servidor (/sync/pull): {}",
                resp.text().unwrap_or_default()
            ));
        }
        let pull_res: PullResponse = resp.json().map_err(|e| e.to_string())?;
        latest_rev = pull_res.latest_revision;
        let page_count = pull_res.records.len();

        for item in pull_res.records {
            let remote_plain = crypto::decrypt_e2ee_payload(dek, &item.ciphertext_b64)?;
            let remote_val: Value = serde_json::from_str(&remote_plain).map_err(|e| e.to_string())?;
            pulled_items.push(DecryptedPullItem {
                entity_type: item.entity_type,
                sync_id: item.sync_id,
                revision: item.revision,
                remote_val,
                updated_at: item.updated_at,
                deleted_at: item.deleted_at,
            });
        }

        let next_cursor = if pull_res.has_more {
            pull_res.last_returned_revision
        } else {
            pull_res.latest_revision
        };
        if !pull_res.has_more || page_count == 0 || next_cursor <= cursor {
            cursor = next_cursor.max(latest_rev);
            break;
        }
        cursor = next_cursor;
    }

    Ok(NetworkSyncOutput {
        refreshed_auth,
        applied: applied_all,
        push_conflicts,
        pulled_items,
        final_cursor: cursor.max(latest_rev),
    })
}

fn apply_network_sync_output(
    app: &AppHandle,
    conn: &Connection,
    snap: &SyncSnapshot,
    out: NetworkSyncOutput,
) -> Result<SyncResultDto, String> {
    if let Some(auth) = &out.refreshed_auth {
        set_meta(conn, "access_token", &auth.access_token)?;
        set_meta(conn, "refresh_token", &auth.refresh_token)?;
    }

    for a in &out.applied {
        let table = table_for_entity(&a.entity_type)?;
        let expected_ua = snap
            .dirty_plain
            .get(&(a.entity_type.clone(), a.sync_id.clone()))
            .map(|x| x.3)
            .unwrap_or(0);
        // Only clear is_dirty if the row wasn't modified locally during the network call
        conn.execute(
            &format!(
                "UPDATE {table} SET base_revision = ?1, is_dirty = CASE WHEN updated_at = ?2 THEN 0 ELSE is_dirty END WHERE sync_id = ?3"
            ),
            params![a.new_revision, expected_ua, a.sync_id],
        )
        .map_err(|e| e.to_string())?;
    }

    let now = chrono::Utc::now().timestamp_millis();
    let mut conflicts_created = 0usize;

    for c in out.push_conflicts {
        let local_opt = read_local_entity_json(conn, &c.entity_type, &c.sync_id)?;
        let local_str = local_opt.map(|(v, _, _, _)| v.to_string());
        let label = c.remote_val["name"]
            .as_str()
            .or_else(|| c.remote_val["date_iso"].as_str())
            .unwrap_or(&c.sync_id);
        let wrapper = serde_json::json!({
            "entity": c.remote_val,
            "revision": c.server_revision,
            "updated_at": c.remote_updated_at,
            "deleted_at": c.remote_deleted_at
        })
        .to_string();

        if upsert_conflict(
            conn,
            &c.entity_type,
            &c.sync_id,
            &format!("rev:{}", c.server_revision),
            &format!("Conflito offline em {} '{}'", c.entity_type, label),
            local_str.as_deref(),
            &wrapper,
            now,
        )? {
            conflicts_created += 1;
        }
    }

    let mut pulled = 0usize;
    for item in out.pulled_items {
        let table = table_for_entity(&item.entity_type)?;
        let is_dirty_local: i32 = conn
            .query_row(
                &format!("SELECT is_dirty FROM {table} WHERE sync_id = ?1"),
                params![item.sync_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        if is_dirty_local == 1 {
            let local_opt = read_local_entity_json(conn, &item.entity_type, &item.sync_id)?;
            let local_str = local_opt.map(|(v, _, _, _)| v.to_string());
            let label = item.remote_val["name"]
                .as_str()
                .or_else(|| item.remote_val["date_iso"].as_str())
                .unwrap_or(&item.sync_id);
            let wrapper = serde_json::json!({
                "entity": item.remote_val,
                "revision": item.revision,
                "updated_at": item.updated_at,
                "deleted_at": item.deleted_at
            })
            .to_string();

            if upsert_conflict(
                conn,
                &item.entity_type,
                &item.sync_id,
                &format!("rev:{}", item.revision),
                &format!("Alteração remota vs local em {} '{}'", item.entity_type, label),
                local_str.as_deref(),
                &wrapper,
                now,
            )? {
                conflicts_created += 1;
            }
        } else {
            apply_remote_entity_json(
                conn,
                &item.entity_type,
                &item.sync_id,
                &item.remote_val,
                item.revision,
                item.updated_at,
                item.deleted_at,
            )?;
            pulled += 1;
        }
    }

    set_meta(conn, "last_revision", &out.final_cursor.to_string())?;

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
        pushed: out.applied.len(),
        pulled,
        conflicts_created,
        latest_revision: out.final_cursor,
    })
}

pub fn sync_now(app: &AppHandle, conn: &Connection, dek: &[u8; 32]) -> Result<SyncResultDto, String> {
    let snap = collect_sync_snapshot(conn)?;
    let out = execute_network_sync(&snap, dek)?;
    apply_network_sync_output(app, conn, &snap, out)
}

/// Non-blocking DB lock sync: holds `state.db` only for quick snapshot/commit, NEVER during HTTP I/O.
pub fn sync_now_state(app: &AppHandle, state: &AppState) -> Result<SyncResultDto, String> {
    let _sync_guard = state.sync_lock.lock().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();

    let (snap, dek) = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        let dek = *dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
        (collect_sync_snapshot(conn)?, dek)
    };

    let out = match execute_network_sync(&snap, &dek) {
        Ok(o) => o,
        Err(err) => {
            let st = if err.contains("rede") || err.contains("timeout") || err.contains("ligação") {
                "offline"
            } else {
                "error"
            };
            let _ = app.emit(
                "sync-status",
                SyncStatusEvent {
                    state: st.into(),
                    message: err.clone(),
                    timestamp: now,
                },
            );
            return Err(err);
        }
    };

    let res = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        apply_network_sync_output(app, conn, &snap, out)?
    };

    let _ = app.emit(
        "sync-status",
        SyncStatusEvent {
            state: "ok".into(),
            message: "Sincronizado".into(),
            timestamp: now,
        },
    );

    Ok(res)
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

fn merge_streak_dates_json(local_val: &Value, remote_val: &Value) -> Value {
    use chrono::{Local, TimeZone};
    let local_dates: Vec<i64> = local_val["completed_dates_json"]
        .as_str()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let remote_dates: Vec<i64> = remote_val["completed_dates_json"]
        .as_str()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();

    let mut by_day: BTreeMap<String, i64> = BTreeMap::new();
    for ts in remote_dates.into_iter().chain(local_dates.into_iter()) {
        if let Some(dt) = Local.timestamp_millis_opt(ts).single() {
            let key = dt.format("%Y-%m-%d").to_string();
            by_day.entry(key).or_insert(ts);
        }
    }
    let merged: Vec<i64> = by_day.into_values().collect();
    let mut out = remote_val.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.insert(
            "completed_dates_json".to_string(),
            Value::String(serde_json::to_string(&merged).unwrap_or_else(|_| "[]".into())),
        );
    }
    out
}

pub fn resolve_sync_conflicts(
    conn: &Connection,
    accepted_ids: Vec<i64>,
    rejected_ids: Vec<i64>,
    merged_streak_ids: Vec<i64>,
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

    for cid in merged_streak_ids {
        let row: Option<(String, String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT entity_type, entity_sync_id, local_value, remote_value FROM sync_conflicts WHERE id = ?1",
                params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .ok();

        if let Some((entity_type, sync_id, Some(local_json), Some(remote_json))) = row {
            if entity_type == "streak" {
                if let (Ok(local_val), Ok(wrapper)) = (
                    serde_json::from_str::<Value>(&local_json),
                    serde_json::from_str::<Value>(&remote_json),
                ) {
                    let rev = wrapper["revision"].as_i64().unwrap_or(0);
                    let merged_val = merge_streak_dates_json(&local_val, &wrapper["entity"]);
                    let now = chrono::Utc::now().timestamp_millis();
                    apply_remote_entity_json(conn, "streak", &sync_id, &merged_val, rev, now, None)?;
                    conn.execute(
                        "UPDATE streaks SET is_dirty = 1 WHERE sync_id = ?1",
                        params![sync_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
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
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client.get(format!("{base}/backup/status")).bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        set_meta(conn, "access_token", &a.access_token)?;
        set_meta(conn, "refresh_token", &a.refresh_token)?;
    }

    if !resp.status().is_success() {
        return Err(format!("Falha ao consultar backups ({})", resp.status()));
    }
    let body: BackupStatusResp = resp.json().map_err(|e| e.to_string())?;
    Ok(body.slots)
}

pub fn trigger_server_backup(conn: &Connection) -> Result<(), String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client.post(format!("{base}/backup/run")).bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        set_meta(conn, "access_token", &a.access_token)?;
        set_meta(conn, "refresh_token", &a.refresh_token)?;
    }

    if !resp.status().is_success() {
        return Err(format!("Falha ao executar backup no servidor: {}", resp.text().unwrap_or_default()));
    }
    Ok(())
}

pub fn restore_server_backup_slot(
    conn: &Connection,
    dek: &[u8; 32],
    slot: i32,
) -> Result<usize, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client
            .get(format!("{base}/backup/download/{slot}"))
            .bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        set_meta(conn, "access_token", &a.access_token)?;
        set_meta(conn, "refresh_token", &a.refresh_token)?;
    }
    if !resp.status().is_success() {
        return Err(format!("Erro ao descarregar backup #{slot} ({})", resp.status()));
    }

    let body: BackupDownloadResp = resp.json().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut restored = 0usize;
    for rec in body.snapshot.records {
        let plain = crypto::decrypt_e2ee_payload(dek, &rec.ciphertext_b64)?;
        let val: Value = serde_json::from_str(&plain).map_err(|e| e.to_string())?;
        apply_remote_entity_json(
            conn,
            &rec.entity_type,
            &rec.sync_id,
            &val,
            rec.revision,
            now,
            rec.deleted_at,
        )?;
        let table = table_for_entity(&rec.entity_type)?;
        conn.execute(
            &format!("UPDATE {table} SET is_dirty = 1 WHERE sync_id = ?1"),
            params![rec.sync_id],
        )
        .map_err(|e| e.to_string())?;
        restored += 1;
    }
    Ok(restored)
}

pub fn list_devices(conn: &Connection) -> Result<Vec<DeviceDto>, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client.get(format!("{base}/auth/devices")).bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        set_meta(conn, "access_token", &a.access_token)?;
        set_meta(conn, "refresh_token", &a.refresh_token)?;
    }
    if !resp.status().is_success() {
        return Err(format!("Falha ao listar dispositivos ({})", resp.status()));
    }
    let body: DevicesResp = resp.json().map_err(|e| e.to_string())?;
    Ok(body.devices)
}

pub fn revoke_device(conn: &Connection, device_id: &str) -> Result<(), String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client
            .delete(format!("{base}/auth/devices/{device_id}"))
            .bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        set_meta(conn, "access_token", &a.access_token)?;
        set_meta(conn, "refresh_token", &a.refresh_token)?;
    }
    if !resp.status().is_success() {
        return Err(format!("Falha ao revogar dispositivo ({})", resp.status()));
    }
    Ok(())
}

pub fn start_auto_sync_scheduler(app: AppHandle) {
    std::thread::spawn(move || {
        // Initial short delay after launch
        std::thread::sleep(std::time::Duration::from_secs(12));

        loop {
            let state = app.state::<AppState>();
            let should_sync = {
                if let (Ok(db_guard), Ok(dek_guard)) = (state.db.lock(), state.dek.lock()) {
                    if let (Some(conn), Some(_)) = (db_guard.as_ref(), dek_guard.as_ref()) {
                        let cfg = get_sync_config(conn);
                        cfg.is_authenticated && !cfg.server_url.is_empty() && !cfg.key_bundle_conflict
                    } else {
                        false
                    }
                } else {
                    false
                }
            };

            if should_sync {
                if let Ok(res) = sync_now_state(&app, &state) {
                    let _ = app.emit("sync-completed", res);
                }
            }

            // Sync every 5 minutes
            std::thread::sleep(std::time::Duration::from_secs(300));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_bytes;
    use crate::db::open_encrypted_db;
    use std::fs;
    use std::path::PathBuf;
    use uuid::Uuid;

    struct TempDb {
        dir: PathBuf,
        conn: Connection,
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn setup_mem_db() -> TempDb {
        let dir = std::env::temp_dir().join(format!("mystreaks_sync_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp test dir");
        let db_path = dir.join("test.db");
        let dek = random_bytes::<32>();
        let conn = open_encrypted_db(&db_path, &dek).expect("open test db");
        TempDb { dir, conn }
    }

    #[test]
    fn upsert_conflict_deduplicates_unresolved_entries() {
        let db = setup_mem_db();
        let conn = &db.conn;
        let inserted1 = upsert_conflict(conn, "task", "t-1", "sync", "desc 1", Some("local1"), "remote1", 100).unwrap();
        let inserted2 = upsert_conflict(conn, "task", "t-1", "sync", "desc 2", Some("local2"), "remote2", 200).unwrap();

        assert!(inserted1);
        assert!(!inserted2);

        let (count, remote_val): (i64, String) = conn
            .query_row(
                "SELECT COUNT(*), MAX(remote_value) FROM sync_conflicts WHERE entity_sync_id = 't-1' AND resolved = 0",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(remote_val, "remote2");
    }

    #[test]
    fn resolve_sync_conflicts_merges_streak_dates_union() {
        let db = setup_mem_db();
        let conn = &db.conn;
        // Distinct UTC/Local calendar days (Nov 14, 16, 17 2023)
        let d1 = 1700000000000i64;
        let d2 = 1700172800000i64;
        let d3 = 1700259200000i64;
        conn.execute(
            "INSERT INTO streaks (sync_id, name, completed_dates_json, updated_at) VALUES ('s-1', 'Corrida', ?1, 10)",
            params![serde_json::to_string(&vec![d1, d2]).unwrap()],
        )
        .unwrap();

        let local_val = serde_json::json!({
            "name": "Corrida",
            "type": "D",
            "completed_dates_json": serde_json::to_string(&vec![d1, d2]).unwrap(),
            "notify_days_json": "[1,2,3,4,5,6,7]",
            "history_json": "[]",
            "is_archived": false
        });
        let remote_wrapper = serde_json::json!({
            "entity": {
                "name": "Corrida",
                "type": "D",
                "completed_dates_json": serde_json::to_string(&vec![d2, d3]).unwrap(),
                "notify_days_json": "[1,2,3,4,5,6,7]",
                "history_json": "[]",
                "is_archived": false
            },
            "revision": 5,
            "updated_at": 50
        });
        conn.execute(
            "INSERT INTO sync_conflicts (id, entity_type, entity_sync_id, field_name, description, local_value, remote_value, resolved, created_at)
             VALUES (1, 'streak', 's-1', 'sync', 'conflict', ?1, ?2, 0, 50)",
            params![local_val.to_string(), remote_wrapper.to_string()],
        )
        .unwrap();

        resolve_sync_conflicts(conn, vec![], vec![], vec![1]).unwrap();

        let (dates_json, base_rev, dirty): (String, i64, i32) = conn
            .query_row(
                "SELECT completed_dates_json, base_revision, is_dirty FROM streaks WHERE sync_id = 's-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let parsed: Vec<i64> = serde_json::from_str(&dates_json).unwrap();
        assert_eq!(parsed.len(), 3);
        assert!(parsed.contains(&d1) && parsed.contains(&d2) && parsed.contains(&d3));
        assert_eq!(base_rev, 5);
        assert_eq!(dirty, 1);
    }

    #[test]
    fn task_subtasks_roundtrip_and_priority_clamp() {
        let db = setup_mem_db();
        let conn = &db.conn;
        let val = serde_json::json!({
            "name": "Projeto Sync",
            "priority": 99,
            "is_completed": false,
            "is_archived": false,
            "subtasks": [
                { "sync_id": "sub-1", "name": "Passo 1", "is_completed": true, "order_index": 0 },
                { "sync_id": "sub-2", "name": "Passo 2", "is_completed": false, "order_index": 1 }
            ]
        });
        apply_remote_entity_json(conn, "task", "task-1", &val, 7, 1234, None).unwrap();

        let prio: i32 = conn
            .query_row("SELECT priority FROM tasks WHERE sync_id = 'task-1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(prio, 5);

        let (encoded, _, _, _) = read_local_entity_json(conn, "task", "task-1").unwrap().unwrap();
        let subs = encoded.get("subtasks").and_then(|v| v.as_array()).unwrap();
        assert_eq!(subs.len(), 2);
        assert_eq!(subs[0]["sync_id"], "sub-1");

        // Legacy payload without "subtasks" key preserves existing subtasks
        let legacy_val = serde_json::json!({
            "name": "Projeto Sync Editado",
            "priority": 0,
            "is_completed": true,
            "is_archived": false
        });
        apply_remote_entity_json(conn, "task", "task-1", &legacy_val, 8, 1235, None).unwrap();
        let sub_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM subtasks WHERE task_sync_id = 'task-1' AND deleted_at IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let prio_clamped_low: i32 = conn
            .query_row("SELECT priority FROM tasks WHERE sync_id = 'task-1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sub_count, 2);
        assert_eq!(prio_clamped_low, 1);
    }

    #[test]
    fn backup_snapshot_record_accepts_numeric_and_string_bigints() {
        let legacy_pg_json = r#"{"entity_type":"task","sync_id":"t-1","revision":"42","ciphertext_b64":"abc","deleted_at":"1700000000000"}"#;
        let rec1: BackupSnapshotRecord = serde_json::from_str(legacy_pg_json).unwrap();
        assert_eq!(rec1.revision, 42);
        assert_eq!(rec1.deleted_at, Some(1700000000000));

        let numeric_json = r#"{"entity_type":"streak","sync_id":"s-1","revision":7,"ciphertext_b64":"xyz","deleted_at":null}"#;
        let rec2: BackupSnapshotRecord = serde_json::from_str(numeric_json).unwrap();
        assert_eq!(rec2.revision, 7);
        assert_eq!(rec2.deleted_at, None);
    }
}
