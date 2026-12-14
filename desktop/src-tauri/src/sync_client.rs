use crate::commands::AppState;
use crate::crypto::{self, VaultConfig};
use reqwest::blocking::{Client, RequestBuilder, Response};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

static HTTP_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();

fn http_client() -> Result<&'static Client, String> {
    HTTP_CLIENT
        .get_or_init(|| {
            Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(30))
                .pool_max_idle_per_host(8)
                .build()
                .map_err(|e| format!("Erro ao inicializar cliente HTTP: {e}"))
        })
        .as_ref()
        .map_err(|e| e.clone())
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SyncConfigDto {
    pub server_url: String,
    pub google_client_id: String,
    pub email: Option<String>,
    pub last_revision: i64,
    pub is_authenticated: bool,
    pub key_bundle_conflict: bool,
    pub auth_type: String,
}

#[derive(Serialize, Clone)]
pub struct SyncStatusEvent {
    pub state: String, // "ok" | "offline" | "error" | "warning"
    pub message: String,
    pub timestamp: i64,
}

#[derive(Serialize, Clone)]
pub struct SyncPreviewItemDto {
    pub entity_type: String,
    pub sync_id: String,
    pub label: String,
    pub action: String, // "pull_new" | "pull_update" | "pull_delete" | "conflict" | "older_remote" | "push_local"
    pub updated_at: i64,
    pub local_updated_at: Option<i64>,
    pub deleted_at: Option<i64>,
    pub is_older_than_local: bool,
    pub summary: String,
}

#[derive(Serialize, Clone)]
pub struct SyncPreviewDto {
    pub server_latest_revision: i64,
    pub local_revision: i64,
    pub last_sync_at: Option<i64>,
    pub last_sync_device: Option<String>,
    pub server_active_records: i64,
    pub server_deleted_records: i64,
    pub local_active_records: i64,
    pub push_count: usize,
    pub pull_new_count: usize,
    pub pull_update_count: usize,
    pub pull_delete_count: usize,
    pub conflict_count: usize,
    pub remote_older_count: usize,
    pub risk_warnings: Vec<String>,
    pub items: Vec<SyncPreviewItemDto>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct LocalCheckpointDto {
    pub id: String,
    pub created_at: i64,
    pub reason: String,
    pub size_bytes: u64,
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
    #[serde(default)]
    pub is_current: bool,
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

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AuthResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub email: String,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PublicAuthConfig {
    pub google_client_id: String,
    pub desktop_client_id: String,
    #[serde(default)]
    pub local_registration_enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummaryResp {
    pub latest_revision: i64,
    pub last_sync_at: Option<i64>,
    pub last_sync_device: Option<String>,
    #[allow(dead_code)]
    pub total_records: i64,
    pub active_records: i64,
    pub deleted_records: i64,
}

#[derive(Clone)]
pub struct PendingAuthSession {
    pub server_url: String,
    pub google_client_id: String,
    pub auth_type: String, // "google" | "local"
    pub device_name: String,
    pub auth: AuthResponse,
    pub remote_bundle: Option<VaultConfig>,
}

#[derive(Deserialize)]
struct BackupStatusResp {
    slots: Vec<BackupSlotDto>,
}

pub fn normalize_server_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    }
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

fn save_auth_session_meta(
    conn: &Connection,
    base: &str,
    auth: &AuthResponse,
    auth_type: &str,
    device_name: &str,
) -> Result<(), String> {
    set_meta(conn, "server_url", base)?;
    set_meta(conn, "access_token", &auth.access_token)?;
    set_meta(conn, "refresh_token", &auth.refresh_token)?;
    set_meta(conn, "email", &auth.email)?;
    set_meta(conn, "auth_type", auth_type)?;
    if !device_name.trim().is_empty() {
        set_meta(conn, "device_name", device_name.trim())?;
    }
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
    let auth_type = get_meta(conn, "auth_type").unwrap_or_else(|| "google".into());
    SyncConfigDto {
        server_url,
        google_client_id,
        email,
        last_revision,
        is_authenticated,
        key_bundle_conflict,
        auth_type,
    }
}

pub fn save_server_url(conn: &Connection, server_url: &str) -> Result<(), String> {
    let normalized = normalize_server_url(server_url);
    set_meta(conn, "server_url", &normalized)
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
        "DELETE FROM sync_meta WHERE key IN ('access_token', 'refresh_token', 'email', 'key_bundle_conflict', 'auth_type', 'last_revision')",
        [],
    )
    .map_err(|e| e.to_string())?;
    let _ = conn.execute("DELETE FROM sync_conflicts", []);
    Ok(())
}

pub fn delete_server_account(conn: &Connection) -> Result<(), String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    let mut token = get_meta(conn, "access_token").ok_or("Sessão não autenticada.")?;
    let mut rt = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;

    let (resp, maybe_auth) = send_with_refresh(&base, &mut token, &mut rt, |client, tok| {
        client.delete(format!("{base}/auth/account")).bearer_auth(tok)
    })?;
    if let Some(a) = maybe_auth {
        let _ = set_meta(conn, "access_token", &a.access_token);
        let _ = set_meta(conn, "refresh_token", &a.refresh_token);
    }
    if !resp.status().is_success() {
        return Err(format!("Falha ao eliminar conta no servidor ({})", resp.status()));
    }
    conn.execute(
        "DELETE FROM sync_meta WHERE key IN ('access_token', 'refresh_token', 'email', 'key_bundle_conflict', 'auth_type', 'last_revision')",
        [],
    )
    .map_err(|e| e.to_string())?;
    let _ = conn.execute("DELETE FROM sync_conflicts", []);
    Ok(())
}

fn format_server_conn_err(base: &str, err: impl std::fmt::Display) -> String {
    if base.starts_with("https://") {
        format!(
            "Erro HTTPS/TLS ao contactar o servidor ({base}): {err}. Se o servidor CasaOS corre na porta :8443 sem 'tailscale serve', usa http:// em vez de https://."
        )
    } else {
        format!("Erro ao contactar o servidor ({base}): {err}")
    }
}

pub fn get_public_auth_config(server_url: &str) -> Result<PublicAuthConfig, String> {
    let base = normalize_server_url(server_url);
    if base.is_empty() {
        return Err("URL do servidor não configurado.".into());
    }
    let client = http_client()?;
    let resp = client
        .get(format!("{base}/auth/config"))
        .send()
        .map_err(|e| format_server_conn_err(&base, e))?;
    if !resp.status().is_success() {
        return Err("Servidor não devolveu configuração (/auth/config).".into());
    }
    resp.json::<PublicAuthConfig>().map_err(|e| e.to_string())
}

pub fn resolve_desktop_client_id(
    server_url: &str,
    override_client_id: Option<&str>,
) -> Result<String, String> {
    if let Some(cid) = override_client_id.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(cid.to_string());
    }
    let cfg = get_public_auth_config(server_url)?;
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

fn fetch_optional_key_bundle(base: &str, access_token: &str) -> Result<Option<VaultConfig>, String> {
    let client = http_client()?;
    let resp = client
        .get(format!("{base}/auth/key-bundle"))
        .bearer_auth(access_token)
        .send()
        .map_err(|e| format!("Erro ao verificar key-bundle do servidor: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!(
            "Falha ao obter key-bundle do servidor ({})",
            resp.status()
        ));
    }
    let bundle: VaultConfig = resp.json().map_err(|e| e.to_string())?;
    Ok(Some(bundle))
}

fn post_google_code_auth(
    base: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    client_id: Option<&str>,
    device_name: &str,
) -> Result<AuthResponse, String> {
    let client = http_client()?;
    let mut body = serde_json::json!({
        "code": code.trim(),
        "codeVerifier": code_verifier.trim(),
        "redirectUri": redirect_uri.trim(),
        "deviceName": device_name
    });
    if let Some(cid) = client_id.map(str::trim).filter(|s| !s.is_empty()) {
        body["clientId"] = Value::String(cid.to_string());
    }
    let resp = client
        .post(format!("{base}/auth/google-code"))
        .json(&body)
        .send()
        .map_err(|e| format_server_conn_err(base, e))?;
    if !resp.status().is_success() {
        let txt = resp.text().unwrap_or_default();
        return Err(format!("Falha na autenticação: {txt}"));
    }
    resp.json::<AuthResponse>().map_err(|e| e.to_string())
}

fn post_google_token_auth(
    base: &str,
    id_token: &str,
    device_name: &str,
) -> Result<AuthResponse, String> {
    let client = http_client()?;
    let resp = client
        .post(format!("{base}/auth/google"))
        .json(&serde_json::json!({
            "idToken": id_token.trim(),
            "deviceName": device_name
        }))
        .send()
        .map_err(|e| format!("Erro de ligação ao servidor: {e}"))?;
    if !resp.status().is_success() {
        let txt = resp.text().unwrap_or_default();
        return Err(format!("Falha na autenticação: {txt}"));
    }
    resp.json::<AuthResponse>().map_err(|e| e.to_string())
}

fn post_local_auth(
    base: &str,
    username: &str,
    password: &str,
    is_register: bool,
    device_name: &str,
) -> Result<AuthResponse, String> {
    let endpoint = if is_register { "/auth/register" } else { "/auth/login" };
    let client = http_client()?;
    let resp = client
        .post(format!("{base}{endpoint}"))
        .json(&serde_json::json!({
            "username": username.trim(),
            "password": password,
            "deviceName": device_name
        }))
        .send()
        .map_err(|e| format_server_conn_err(base, e))?;
    if !resp.status().is_success() {
        let txt = resp.text().unwrap_or_default();
        return Err(format!("Falha na autenticação local: {txt}"));
    }
    resp.json::<AuthResponse>().map_err(|e| e.to_string())
}

pub fn auth_with_google_code(
    conn: &Connection,
    server_url: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    client_id: Option<&str>,
    device_name: &str,
) -> Result<SyncConfigDto, String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_code_auth(&base, code, code_verifier, redirect_uri, client_id, device_name)?;
    save_auth_session_meta(conn, &base, &auth, "google", device_name)?;
    Ok(get_sync_config(conn))
}

pub fn auth_with_google_token(
    conn: &Connection,
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<SyncConfigDto, String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_token_auth(&base, id_token, device_name)?;
    save_auth_session_meta(conn, &base, &auth, "google", device_name)?;
    Ok(get_sync_config(conn))
}

pub fn bootstrap_auth_google_code(
    server_url: &str,
    google_client_id: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
    device_name: &str,
) -> Result<PendingAuthSession, String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_code_auth(
        &base,
        code,
        code_verifier,
        redirect_uri,
        Some(google_client_id),
        device_name,
    )?;
    let remote_bundle = fetch_optional_key_bundle(&base, &auth.access_token)?;
    Ok(PendingAuthSession {
        server_url: base,
        google_client_id: google_client_id.trim().to_string(),
        auth_type: "google".into(),
        device_name: device_name.trim().to_string(),
        auth,
        remote_bundle,
    })
}

pub fn bootstrap_auth_google_token(
    server_url: &str,
    google_client_id: &str,
    id_token: &str,
    device_name: &str,
) -> Result<PendingAuthSession, String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_token_auth(&base, id_token, device_name)?;
    let remote_bundle = fetch_optional_key_bundle(&base, &auth.access_token)?;
    Ok(PendingAuthSession {
        server_url: base,
        google_client_id: google_client_id.trim().to_string(),
        auth_type: "google".into(),
        device_name: device_name.trim().to_string(),
        auth,
        remote_bundle,
    })
}

pub fn bootstrap_auth_local(
    server_url: &str,
    username: &str,
    password: &str,
    is_register: bool,
    device_name: &str,
) -> Result<PendingAuthSession, String> {
    let base = normalize_server_url(server_url);
    let auth = post_local_auth(&base, username, password, is_register, device_name)?;
    let remote_bundle = fetch_optional_key_bundle(&base, &auth.access_token)?;
    Ok(PendingAuthSession {
        server_url: base,
        google_client_id: String::new(),
        auth_type: "local".into(),
        device_name: device_name.trim().to_string(),
        auth,
        remote_bundle,
    })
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
    set_meta(conn, "pending_key_bundle_upload", "0")?;
    Ok(true)
}

pub fn mark_pending_key_bundle_upload(conn: &Connection, pending: bool) -> Result<(), String> {
    set_meta(
        conn,
        "pending_key_bundle_upload",
        if pending { "1" } else { "0" },
    )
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
    set_meta(conn, "pending_key_bundle_upload", "0")?;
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

    if use_recovery_key && new_password.is_some() {
        upload_key_bundle(conn, cfg_path)?;
    }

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
    client_id: Option<&str>,
    device_name: &str,
) -> Result<(AuthResponse, VaultConfig), String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_code_auth(&base, code, code_verifier, redirect_uri, client_id, device_name)?;
    let bundle = fetch_optional_key_bundle(&base, &auth.access_token)?
        .ok_or_else(|| "Nenhum cofre encontrado neste servidor para esta conta Google.".to_string())?;
    Ok((auth, bundle))
}

pub fn authenticate_and_fetch_bundle(
    server_url: &str,
    id_token: &str,
    device_name: &str,
) -> Result<(AuthResponse, VaultConfig), String> {
    let base = normalize_server_url(server_url);
    let auth = post_google_token_auth(&base, id_token, device_name)?;
    let bundle = fetch_optional_key_bundle(&base, &auth.access_token)?
        .ok_or_else(|| "Nenhum cofre encontrado neste servidor para esta conta Google.".to_string())?;
    Ok((auth, bundle))
}

pub fn save_restored_session(
    conn: &Connection,
    server_url: &str,
    google_client_id: &str,
    auth: &AuthResponse,
    auth_type: &str,
    device_name: &str,
) -> Result<(), String> {
    let base = normalize_server_url(server_url);
    save_oauth_client_id(conn, google_client_id)?;
    save_auth_session_meta(conn, &base, auth, auth_type, device_name)?;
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

fn collect_dirty_subtasks_map(conn: &Connection) -> Result<HashMap<String, Vec<Value>>, String> {
    let mut map: HashMap<String, Vec<Value>> = HashMap::new();
    let mut stmt = conn
        .prepare(
            "SELECT s.task_sync_id, s.sync_id, s.name, s.is_completed, s.order_index
             FROM subtasks s
             INNER JOIN tasks t ON t.sync_id = s.task_sync_id
             WHERE t.is_dirty = 1 AND s.deleted_at IS NULL
             ORDER BY s.order_index ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |sr| {
            Ok((
                sr.get::<_, String>(0)?,
                serde_json::json!({
                    "sync_id": sr.get::<_, String>(1)?,
                    "name": sr.get::<_, String>(2)?,
                    "is_completed": sr.get::<_, i32>(3)? != 0,
                    "order_index": sr.get::<_, i32>(4)?,
                }),
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows.flatten() {
        map.entry(row.0).or_default().push(row.1);
    }
    Ok(map)
}

fn read_local_entity_json(
    conn: &Connection,
    entity_type: &str,
    sync_id: &str,
) -> Result<Option<(Value, i64, Option<i64>, i64)>, String> {
    read_local_entity_json_with_subs(conn, entity_type, sync_id, None)
}

fn read_local_entity_json_with_subs(
    conn: &Connection,
    entity_type: &str,
    sync_id: &str,
    preloaded_subs: Option<&mut HashMap<String, Vec<Value>>>,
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
                    "SELECT name, is_completed, completion_date, priority, tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day, updated_at, deleted_at, base_revision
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
                        "is_all_day": r.get::<_, i32>(13)? != 0,
                    });
                    Ok((v, r.get::<_, i64>(14)?, r.get::<_, Option<i64>>(15)?, r.get::<_, i64>(16)?))
                })
                .map_err(|e| e.to_string())?;
            let mut res = rows.next().transpose().map_err(|e| e.to_string())?;
            if let Some((ref mut val, _, _, _)) = res {
                let subs: Vec<Value> = if let Some(map) = preloaded_subs {
                    map.remove(sync_id).unwrap_or_default()
                } else {
                    let mut sub_stmt = conn
                        .prepare(
                            "SELECT sync_id, name, is_completed, order_index
                             FROM subtasks WHERE task_sync_id = ?1 AND deleted_at IS NULL ORDER BY order_index ASC",
                        )
                        .map_err(|e| e.to_string())?;
                    let collected: Vec<Value> = sub_stmt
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
                    collected
                };
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("subtasks".to_string(), Value::Array(subs));
                }
            }
            Ok(res)
        }
        "list" => {
            let mut stmt = conn
                .prepare(
                    "SELECT name, content, tag, background_color, is_pinned, order_index, is_archived, checklist_json, updated_at, deleted_at, base_revision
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
                        "checklist_json": r.get::<_, String>(7)?,
                    });
                    Ok((v, r.get::<_, i64>(8)?, r.get::<_, Option<i64>>(9)?, r.get::<_, i64>(10)?))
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
                "INSERT INTO tasks (sync_id, name, is_completed, completion_date, priority, tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, is_all_day, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, is_completed = excluded.is_completed,
                    completion_date = excluded.completion_date, priority = excluded.priority,
                    tag = excluded.tag, order_index = excluded.order_index, notes = excluded.notes,
                    due_date = excluded.due_date, end_date = excluded.end_date,
                    reminder_minutes_before = excluded.reminder_minutes_before, recurrence_id = excluded.recurrence_id,
                    is_archived = excluded.is_archived, completion_note = excluded.completion_note,
                    is_all_day = excluded.is_all_day,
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
                    v["is_all_day"].as_bool().unwrap_or(false) as i32,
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
                "INSERT INTO lists (sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived, checklist_json, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, content = excluded.content, tag = excluded.tag,
                    background_color = excluded.background_color, is_pinned = excluded.is_pinned,
                    order_index = excluded.order_index, is_archived = excluded.is_archived,
                    checklist_json = excluded.checklist_json,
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
                    v["checklist_json"].as_str().unwrap_or("[]"),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "tag" => {
            let new_name = v["name"].as_str().unwrap_or("");
            let prev_name: Option<String> = conn
                .query_row(
                    "SELECT name FROM tags WHERE sync_id = ?1",
                    params![sync_id],
                    |r| r.get(0),
                )
                .ok();
            conn.execute(
                "INSERT INTO tags (sync_id, name, color, type, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    name = excluded.name, color = excluded.color, type = excluded.type,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    new_name,
                    v["color"].as_str().unwrap_or("#757575"),
                    v["type"].as_str().unwrap_or("S"),
                    updated_at,
                    deleted_at,
                    revision
                ],
            )
            .map_err(|e| e.to_string())?;
            if let Some(old_name) = prev_name {
                if !new_name.is_empty() && old_name != new_name {
                    for tbl in ["streaks", "tasks", "lists"] {
                        let _ = conn.execute(
                            &format!(
                                "UPDATE {tbl} SET tag = ?1 WHERE deleted_at IS NULL AND tag IS NOT NULL AND LOWER(tag) = LOWER(?2)"
                            ),
                            params![new_name, old_name],
                        );
                    }
                }
            }
        }
        "diary" => {
            let date_iso = v["date_iso"].as_str().unwrap_or("1970-01-01");
            // Prevent UNIQUE(date_iso) constraint violation when another device generated a different sync_id for the same calendar date
            conn.execute(
                "DELETE FROM diary_entries WHERE date_iso = ?1 AND sync_id != ?2",
                params![date_iso, sync_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO diary_entries (sync_id, date_iso, content, mood, updated_at, deleted_at, base_revision, is_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
                 ON CONFLICT(sync_id) DO UPDATE SET
                    date_iso = excluded.date_iso,
                    content = excluded.content, mood = excluded.mood,
                    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
                    base_revision = excluded.base_revision, is_dirty = 0",
                params![
                    sync_id,
                    date_iso,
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

fn resolve_unresolved_conflicts_for_entity(
    conn: &Connection,
    entity_type: &str,
    entity_sync_id: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE sync_conflicts SET resolved = 1 WHERE entity_type = ?1 AND entity_sync_id = ?2 AND resolved = 0",
        params![entity_type, entity_sync_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn opt_str_norm(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

fn normalized_int_set(v: &Value, key: &str) -> Vec<i64> {
    let mut nums: Vec<i64> = v
        .get(key)
        .and_then(|x| x.as_str())
        .and_then(|s| serde_json::from_str::<Vec<i64>>(s).ok())
        .unwrap_or_default();
    nums.sort_unstable();
    nums.dedup();
    nums
}

fn normalized_streak_days(v: &Value) -> Vec<String> {
    use chrono::{Local, TimeZone};
    let nums = normalized_int_set(v, "completed_dates_json");
    let mut days: Vec<String> = nums
        .into_iter()
        .map(|ts| {
            Local
                .timestamp_millis_opt(ts)
                .single()
                .map(|dt| dt.format("%Y-%m-%d").to_string())
                .unwrap_or_else(|| ts.to_string())
        })
        .collect();
    days.sort();
    days.dedup();
    days
}

fn normalized_subtasks(v: &Value) -> Vec<(i64, String, bool)> {
    let mut subs: Vec<(i64, String, bool)> = v
        .get("subtasks")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(idx, s)| {
                    let name = s.get("name")?.as_str()?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let done = s.get("is_completed").and_then(|x| x.as_bool()).unwrap_or(false);
                    let order = s.get("order_index").and_then(|x| x.as_i64()).unwrap_or(idx as i64);
                    Some((order, name, done))
                })
                .collect()
        })
        .unwrap_or_default();
    subs.sort();
    subs
}

fn normalized_checklist(v: &Value) -> Vec<(i64, String, bool)> {
    let raw = v.get("checklist_json").and_then(|x| x.as_str()).unwrap_or("[]");
    let parsed: Vec<Value> = serde_json::from_str(raw).unwrap_or_default();
    let mut items: Vec<(i64, String, bool)> = parsed
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let text = item.get("text")?.as_str()?.trim().to_string();
            if text.is_empty() {
                return None;
            }
            let checked = item.get("is_checked").and_then(|x| x.as_bool()).unwrap_or(false);
            let order = item.get("order_index").and_then(|x| x.as_i64()).unwrap_or(idx as i64);
            Some((order, text, checked))
        })
        .collect();
    items.sort();
    items
}

/// Compares two decrypted entity payloads semantically, ignoring transport/derived
/// noise (`sync_id`, `history_json`, blank vs null optional strings, array ordering).
fn entities_semantically_equal(
    entity_type: &str,
    local_val: &Value,
    local_deleted_at: Option<i64>,
    remote_val: &Value,
    remote_deleted_at: Option<i64>,
) -> bool {
    match (local_deleted_at.is_some(), remote_deleted_at.is_some()) {
        (true, true) => return true,
        (a, b) if a != b => return false,
        _ => {}
    }

    match entity_type {
        "streak" => {
            local_val["name"].as_str().unwrap_or("") == remote_val["name"].as_str().unwrap_or("")
                && local_val["type"].as_str().unwrap_or("D") == remote_val["type"].as_str().unwrap_or("D")
                && local_val["is_archived"].as_bool().unwrap_or(false)
                    == remote_val["is_archived"].as_bool().unwrap_or(false)
                && local_val["order_index"].as_i64().unwrap_or(0)
                    == remote_val["order_index"].as_i64().unwrap_or(0)
                && local_val["remind_hour"].as_i64() == remote_val["remind_hour"].as_i64()
                && local_val["remind_minute"].as_i64() == remote_val["remind_minute"].as_i64()
                && opt_str_norm(local_val, "tag") == opt_str_norm(remote_val, "tag")
                && normalized_streak_days(local_val) == normalized_streak_days(remote_val)
                && normalized_int_set(local_val, "notify_days_json")
                    == normalized_int_set(remote_val, "notify_days_json")
        }
        "task" => {
            local_val["name"].as_str().unwrap_or("") == remote_val["name"].as_str().unwrap_or("")
                && local_val["is_completed"].as_bool().unwrap_or(false)
                    == remote_val["is_completed"].as_bool().unwrap_or(false)
                && local_val["completion_date"].as_i64() == remote_val["completion_date"].as_i64()
                && local_val["priority"].as_i64().unwrap_or(3).clamp(1, 5)
                    == remote_val["priority"].as_i64().unwrap_or(3).clamp(1, 5)
                && opt_str_norm(local_val, "tag") == opt_str_norm(remote_val, "tag")
                && local_val["order_index"].as_i64().unwrap_or(0)
                    == remote_val["order_index"].as_i64().unwrap_or(0)
                && opt_str_norm(local_val, "notes") == opt_str_norm(remote_val, "notes")
                && local_val["due_date"].as_i64() == remote_val["due_date"].as_i64()
                && local_val["end_date"].as_i64() == remote_val["end_date"].as_i64()
                && local_val["is_all_day"].as_bool().unwrap_or(false)
                    == remote_val["is_all_day"].as_bool().unwrap_or(false)
                && (local_val["is_all_day"].as_bool().unwrap_or(false)
                    || local_val["reminder_minutes_before"].as_i64()
                        == remote_val["reminder_minutes_before"].as_i64())
                && opt_str_norm(local_val, "recurrence_id")
                    == opt_str_norm(remote_val, "recurrence_id")
                && local_val["is_archived"].as_bool().unwrap_or(false)
                    == remote_val["is_archived"].as_bool().unwrap_or(false)
                && opt_str_norm(local_val, "completion_note")
                    == opt_str_norm(remote_val, "completion_note")
                && normalized_subtasks(local_val) == normalized_subtasks(remote_val)
        }
        "list" => {
            local_val["name"].as_str().unwrap_or("Sem título")
                == remote_val["name"].as_str().unwrap_or("Sem título")
                && local_val["content"].as_str().unwrap_or("")
                    == remote_val["content"].as_str().unwrap_or("")
                && opt_str_norm(local_val, "tag") == opt_str_norm(remote_val, "tag")
                && opt_str_norm(local_val, "background_color")
                    .map(|s| s.to_lowercase())
                    == opt_str_norm(remote_val, "background_color").map(|s| s.to_lowercase())
                && local_val["is_pinned"].as_bool().unwrap_or(false)
                    == remote_val["is_pinned"].as_bool().unwrap_or(false)
                && local_val["order_index"].as_i64().unwrap_or(0)
                    == remote_val["order_index"].as_i64().unwrap_or(0)
                && local_val["is_archived"].as_bool().unwrap_or(false)
                    == remote_val["is_archived"].as_bool().unwrap_or(false)
                && normalized_checklist(local_val) == normalized_checklist(remote_val)
        }
        "tag" => {
            local_val["name"].as_str().unwrap_or("") == remote_val["name"].as_str().unwrap_or("")
                && local_val["color"].as_str().unwrap_or("#757575").to_lowercase()
                    == remote_val["color"].as_str().unwrap_or("#757575").to_lowercase()
                && local_val["type"].as_str().unwrap_or("S")
                    == remote_val["type"].as_str().unwrap_or("S")
        }
        "diary" => {
            local_val["date_iso"].as_str().unwrap_or("")
                == remote_val["date_iso"].as_str().unwrap_or("")
                && local_val["content"].as_str().unwrap_or("")
                    == remote_val["content"].as_str().unwrap_or("")
                && opt_str_norm(local_val, "mood") == opt_str_norm(remote_val, "mood")
        }
        _ => local_val == remote_val,
    }
}

struct LocalEntitySummary {
    updated_at: i64,
    deleted_at: Option<i64>,
    is_dirty: i32,
}

struct SyncSnapshot {
    base: String,
    access_token: String,
    refresh_token: String,
    since_rev: i64,
    device_name: String,
    dirty_plain: HashMap<(String, String), (i64, Value, Option<i64>, i64)>, // (base_rev, json, deleted_at, updated_at)
    pending_key_bundle: Option<VaultConfig>,
}

fn entity_label_and_summary(entity_type: &str, v: &Value, deleted_at: Option<i64>) -> (String, String) {
    let raw_label = v["name"]
        .as_str()
        .or_else(|| v["date_iso"].as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let label = if raw_label.is_empty() {
        entity_type.to_string()
    } else {
        raw_label
    };
    if deleted_at.is_some() {
        return (label, "Marcado para eliminação".into());
    }
    let summary = match entity_type {
        "streak" => {
            let stype = v["type"].as_str().unwrap_or("D");
            let dates_count = v["completed_dates_json"]
                .as_str()
                .and_then(|s| serde_json::from_str::<Vec<i64>>(s).ok())
                .map(|d| d.len())
                .unwrap_or(0);
            format!("Hábito ({stype}) • {dates_count} registos")
        }
        "task" => {
            let done = v["is_completed"].as_bool().unwrap_or(false);
            let prio = v["priority"].as_i64().unwrap_or(3);
            if done {
                format!("Tarefa concluída • P{prio}")
            } else {
                format!("Tarefa pendente • P{prio}")
            }
        }
        "list" => {
            let len = v["content"].as_str().map(|s| s.chars().count()).unwrap_or(0);
            format!("Nota • {len} caracteres")
        }
        "tag" => {
            let color = v["color"].as_str().unwrap_or("#757575");
            format!("Etiqueta ({color})")
        }
        "diary" => {
            let len = v["content"].as_str().map(|s| s.chars().count()).unwrap_or(0);
            format!("Diário • {len} caracteres")
        }
        _ => entity_type.to_string(),
    };
    (label, summary)
}

fn count_active_local_records(conn: &Connection) -> i64 {
    let mut total = 0i64;
    for table in ["streaks", "tasks", "lists", "tags", "diary_entries"] {
        let count: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE deleted_at IS NULL"),
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        total += count;
    }
    total
}

fn collect_local_meta_map(conn: &Connection) -> Result<HashMap<(String, String), LocalEntitySummary>, String> {
    let mut map = HashMap::new();
    for entity_type in ["streak", "task", "list", "tag", "diary"] {
        let table = table_for_entity(entity_type)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT sync_id, updated_at, deleted_at, is_dirty FROM {table}"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, i32>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            let (sync_id, updated_at, deleted_at, is_dirty) = row;
            map.insert(
                (entity_type.to_string(), sync_id),
                LocalEntitySummary {
                    updated_at,
                    deleted_at,
                    is_dirty,
                },
            );
        }
    }
    Ok(map)
}

fn collect_sync_snapshot(conn: &Connection) -> Result<SyncSnapshot, String> {
    collect_sync_snapshot_with_cfg(conn, None)
}

fn collect_sync_snapshot_with_cfg(
    conn: &Connection,
    cfg_path: Option<&Path>,
) -> Result<SyncSnapshot, String> {
    let base = get_meta(conn, "server_url").ok_or("URL do servidor não configurado.")?;
    if base.is_empty() {
        return Err("URL do servidor não configurado.".into());
    }
    let access_token = get_meta(conn, "access_token").unwrap_or_default();
    let refresh_token = get_meta(conn, "refresh_token").ok_or("Sessão não autenticada.")?;
    let since_rev = get_meta(conn, "last_revision")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);
    let device_name = get_meta(conn, "device_name").unwrap_or_else(|| "MyStreaks Desktop".into());
    let pending_key_bundle = if get_meta(conn, "pending_key_bundle_upload").as_deref() == Some("1")
    {
        cfg_path.and_then(|p| crypto::read_vault_config(p).ok())
    } else {
        None
    };

    let mut dirty_plain = HashMap::new();
    let mut dirty_subtasks = collect_dirty_subtasks_map(conn)?;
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
            let subs_opt = if entity_type == "task" {
                Some(&mut dirty_subtasks)
            } else {
                None
            };
            if let Some((val, updated_at, deleted_at, base_rev)) =
                read_local_entity_json_with_subs(conn, entity_type, &sync_id, subs_opt)?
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
        device_name,
        dirty_plain,
        pending_key_bundle,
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
    key_bundle_uploaded: bool,
}

struct PartialSyncError {
    message: String,
    refreshed_auth: Option<AuthResponse>,
    applied: Vec<AppliedItem>,
    push_conflicts: Vec<DecryptedConflictItem>,
    key_bundle_uploaded: bool,
}

fn fetch_all_pulled_items(
    base: &str,
    access_token: &mut String,
    refresh_token: &mut String,
    refreshed_auth: &mut Option<AuthResponse>,
    dek: &[u8; 32],
    since_rev: i64,
) -> Result<(Vec<DecryptedPullItem>, i64), String> {
    let mut cursor = since_rev;
    let mut latest_rev: i64;
    let mut pulled_items: Vec<DecryptedPullItem> = Vec::new();

    loop {
        let (resp, maybe_auth) = send_with_refresh(
            base,
            access_token,
            refresh_token,
            |client, tok| {
                client
                    .get(format!("{base}/sync/pull?since_revision={cursor}&limit=500"))
                    .bearer_auth(tok)
            },
        )?;
        if let Some(a) = maybe_auth {
            *refreshed_auth = Some(a);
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

    Ok((pulled_items, cursor.max(latest_rev)))
}

fn execute_network_sync(
    snap: &SyncSnapshot,
    dek: &[u8; 32],
    force_overwrite_older: bool,
) -> Result<NetworkSyncOutput, PartialSyncError> {
    let mut access_token = snap.access_token.clone();
    let mut refresh_token = snap.refresh_token.clone();
    let mut refreshed_auth: Option<AuthResponse> = None;
    let mut key_bundle_uploaded = false;
    let mut applied_all: Vec<AppliedItem> = Vec::new();
    let mut push_conflicts: Vec<DecryptedConflictItem> = Vec::new();

    if access_token.is_empty() {
        let auth = refresh_access_token_http(&snap.base, &refresh_token).map_err(|message| {
            PartialSyncError {
                message,
                refreshed_auth: None,
                applied: Vec::new(),
                push_conflicts: Vec::new(),
                key_bundle_uploaded: false,
            }
        })?;
        access_token = auth.access_token.clone();
        refresh_token = auth.refresh_token.clone();
        refreshed_auth = Some(auth);
    }

    if let Some(ref cfg) = snap.pending_key_bundle {
        let (resp, maybe_auth) = send_with_refresh(
            &snap.base,
            &mut access_token,
            &mut refresh_token,
            |client, tok| {
                client
                    .put(format!("{}/auth/key-bundle", snap.base))
                    .bearer_auth(tok)
                    .json(cfg)
            },
        )
        .map_err(|message| PartialSyncError {
            message,
            refreshed_auth: refreshed_auth.clone(),
            applied: Vec::new(),
            push_conflicts: Vec::new(),
            key_bundle_uploaded: false,
        })?;
        if let Some(a) = maybe_auth {
            refreshed_auth = Some(a);
        }
        if !resp.status().is_success() {
            return Err(PartialSyncError {
                message: format!(
                    "Falha ao sincronizar key-bundle pendente: {}",
                    resp.text().unwrap_or_default()
                ),
                refreshed_auth,
                applied: Vec::new(),
                push_conflicts: Vec::new(),
                key_bundle_uploaded: false,
            });
        }
        key_bundle_uploaded = true;
    }

    // 1. Encrypt dirty payloads outside DB lock
    let mut push_records: Vec<PushRecord> = Vec::with_capacity(snap.dirty_plain.len());
    for ((entity_type, sync_id), (base_rev, val, deleted_at, updated_at)) in &snap.dirty_plain {
        let cipher = crypto::encrypt_e2ee_payload(dek, &val.to_string()).map_err(|message| {
            PartialSyncError {
                message,
                refreshed_auth: refreshed_auth.clone(),
                applied: Vec::new(),
                push_conflicts: Vec::new(),
                key_bundle_uploaded,
            }
        })?;
        push_records.push(PushRecord {
            entity_type: entity_type.clone(),
            sync_id: sync_id.clone(),
            base_revision: *base_rev,
            ciphertext_b64: cipher,
            updated_at: *updated_at,
            deleted_at: *deleted_at,
        });
    }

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
                    .json(&serde_json::json!({
                        "records": chunk_vec,
                        "deviceName": snap.device_name,
                        "forceOverwriteOlder": force_overwrite_older
                    }))
            },
        )
        .map_err(|message| PartialSyncError {
            message,
            refreshed_auth: refreshed_auth.clone(),
            applied: std::mem::take(&mut applied_all),
            push_conflicts: std::mem::take(&mut push_conflicts),
            key_bundle_uploaded,
        })?;
        if let Some(a) = maybe_auth {
            refreshed_auth = Some(a);
        }
        if !resp.status().is_success() {
            return Err(PartialSyncError {
                message: format!(
                    "Erro no servidor (/sync/push): {}",
                    resp.text().unwrap_or_default()
                ),
                refreshed_auth,
                applied: applied_all,
                push_conflicts,
                key_bundle_uploaded,
            });
        }
        let push_res: PushResponse = resp.json().map_err(|e| PartialSyncError {
            message: e.to_string(),
            refreshed_auth: refreshed_auth.clone(),
            applied: std::mem::take(&mut applied_all),
            push_conflicts: std::mem::take(&mut push_conflicts),
            key_bundle_uploaded,
        })?;
        applied_all.extend(push_res.applied);
        for c in push_res.conflicts {
            let remote_plain =
                crypto::decrypt_e2ee_payload(dek, &c.remote_ciphertext_b64).map_err(|message| {
                    PartialSyncError {
                        message,
                        refreshed_auth: refreshed_auth.clone(),
                        applied: std::mem::take(&mut applied_all),
                        push_conflicts: std::mem::take(&mut push_conflicts),
                        key_bundle_uploaded,
                    }
                })?;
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

    // 2. Paginated pull (skip records just pushed by this run)
    let (mut pulled_items, final_cursor) = match fetch_all_pulled_items(
        &snap.base,
        &mut access_token,
        &mut refresh_token,
        &mut refreshed_auth,
        dek,
        snap.since_rev,
    ) {
        Ok(res) => res,
        Err(message) => {
            return Err(PartialSyncError {
                message,
                refreshed_auth,
                applied: applied_all,
                push_conflicts,
                key_bundle_uploaded,
            });
        }
    };
    if !applied_all.is_empty() && !pulled_items.is_empty() {
        let just_pushed: HashSet<(String, String, i64)> = applied_all
            .iter()
            .map(|a| (a.entity_type.clone(), a.sync_id.clone(), a.new_revision))
            .collect();
        pulled_items.retain(|item| {
            !just_pushed.contains(&(item.entity_type.clone(), item.sync_id.clone(), item.revision))
        });
    }

    Ok(NetworkSyncOutput {
        refreshed_auth,
        applied: applied_all,
        push_conflicts,
        pulled_items,
        final_cursor,
        key_bundle_uploaded,
    })
}

fn analyze_sync_preview(
    summary: &SyncSummaryResp,
    snap: &SyncSnapshot,
    local_meta: &HashMap<(String, String), LocalEntitySummary>,
    local_active_records: i64,
    pulled_items: &[DecryptedPullItem],
) -> SyncPreviewDto {
    let mut pull_new_count = 0usize;
    let mut pull_update_count = 0usize;
    let mut pull_delete_count = 0usize;
    let mut conflict_count = 0usize;
    let mut remote_older_count = 0usize;
    let mut items: Vec<SyncPreviewItemDto> = Vec::new();

    for ((etype, sid), (_base_rev, val, deleted_at, updated_at)) in &snap.dirty_plain {
        let (label, sum) = entity_label_and_summary(etype, val, *deleted_at);
        items.push(SyncPreviewItemDto {
            entity_type: etype.clone(),
            sync_id: sid.clone(),
            label,
            action: "push_local".into(),
            updated_at: *updated_at,
            local_updated_at: Some(*updated_at),
            deleted_at: *deleted_at,
            is_older_than_local: false,
            summary: format!("A enviar: {sum}"),
        });
    }

    for item in pulled_items {
        let key = (item.entity_type.clone(), item.sync_id.clone());
        let local_opt = local_meta.get(&key);
        let (label, sum) = entity_label_and_summary(&item.entity_type, &item.remote_val, item.deleted_at);

        let (action, is_older_than_local, local_updated_at) = match local_opt {
            None => {
                if item.deleted_at.is_some() {
                    continue;
                }
                pull_new_count += 1;
                ("pull_new".to_string(), false, None)
            }
            Some(local) => {
                let older = local.deleted_at.is_none()
                    && local.is_dirty == 0
                    && item.updated_at + 60_000 < local.updated_at;
                if older {
                    remote_older_count += 1;
                }
                if local.is_dirty == 1 {
                    conflict_count += 1;
                    ("conflict".to_string(), false, Some(local.updated_at))
                } else if item.deleted_at.is_some() && local.deleted_at.is_none() {
                    pull_delete_count += 1;
                    ("pull_delete".to_string(), older, Some(local.updated_at))
                } else if older {
                    pull_update_count += 1;
                    ("older_remote".to_string(), true, Some(local.updated_at))
                } else {
                    pull_update_count += 1;
                    ("pull_update".to_string(), false, Some(local.updated_at))
                }
            }
        };

        items.push(SyncPreviewItemDto {
            entity_type: item.entity_type.clone(),
            sync_id: item.sync_id.clone(),
            label,
            action,
            updated_at: item.updated_at,
            local_updated_at,
            deleted_at: item.deleted_at,
            is_older_than_local,
            summary: sum,
        });
    }

    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    items.truncate(150);

    let mut risk_warnings: Vec<String> = Vec::new();
    if remote_older_count > 0 {
        risk_warnings.push(format!(
            "Atenção: {remote_older_count} registo(s) do servidor têm data mais antiga do que os teus dados locais (possível versão anterior)."
        ));
    }
    if pull_delete_count >= 3
        || (pull_delete_count > 0
            && local_active_records > 0
            && (pull_delete_count as i64) * 2 >= local_active_records)
    {
        risk_warnings.push(format!(
            "Atenção: Esta sincronização vai eliminar {pull_delete_count} registo(s) neste dispositivo."
        ));
    }
    if conflict_count > 0 {
        risk_warnings.push(format!(
            "{conflict_count} item(ns) têm alterações simultâneas cá e noutro dispositivo (será aberto conflito para decidires manualmente)."
        ));
    }
    if summary.active_records == 0 && local_active_records > 0 && snap.since_rev > 0 {
        risk_warnings.push(format!(
            "O servidor não tem registos ativos enquanto este dispositivo tem {local_active_records}."
        ));
    }

    SyncPreviewDto {
        server_latest_revision: summary.latest_revision,
        local_revision: snap.since_rev,
        last_sync_at: summary.last_sync_at,
        last_sync_device: summary.last_sync_device.clone(),
        server_active_records: summary.active_records,
        server_deleted_records: summary.deleted_records,
        local_active_records,
        push_count: snap.dirty_plain.len(),
        pull_new_count,
        pull_update_count,
        pull_delete_count,
        conflict_count,
        remote_older_count,
        risk_warnings,
        items,
    }
}

pub fn get_sync_preview_state(state: &AppState) -> Result<SyncPreviewDto, String> {
    let (snap, dek, local_meta, local_active) = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        let dek = *dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
        (
            collect_sync_snapshot(conn)?,
            dek,
            collect_local_meta_map(conn)?,
            count_active_local_records(conn),
        )
    };

    let mut access_token = snap.access_token.clone();
    let mut refresh_token = snap.refresh_token.clone();
    let mut refreshed_auth: Option<AuthResponse> = None;

    if access_token.is_empty() {
        let auth = refresh_access_token_http(&snap.base, &refresh_token)?;
        access_token = auth.access_token.clone();
        refresh_token = auth.refresh_token.clone();
        refreshed_auth = Some(auth);
    }

    let (summary_resp, maybe_auth) = send_with_refresh(
        &snap.base,
        &mut access_token,
        &mut refresh_token,
        |client, tok| client.get(format!("{}/sync/summary", snap.base)).bearer_auth(tok),
    )?;
    if let Some(a) = maybe_auth {
        refreshed_auth = Some(a);
    }
    if !summary_resp.status().is_success() {
        return Err(format!(
            "Erro ao consultar resumo no servidor ({})",
            summary_resp.status()
        ));
    }
    let summary: SyncSummaryResp = summary_resp.json().map_err(|e| e.to_string())?;

    let (pulled_items, _) = fetch_all_pulled_items(
        &snap.base,
        &mut access_token,
        &mut refresh_token,
        &mut refreshed_auth,
        &dek,
        snap.since_rev,
    )?;

    if let Some(auth) = refreshed_auth {
        if let Ok(db_guard) = state.db.lock() {
            if let Some(conn) = db_guard.as_ref() {
                let _ = set_meta(conn, "access_token", &auth.access_token);
                let _ = set_meta(conn, "refresh_token", &auth.refresh_token);
            }
        }
    }

    Ok(analyze_sync_preview(
        &summary,
        &snap,
        &local_meta,
        local_active,
        &pulled_items,
    ))
}

pub fn save_local_checkpoint(
    app_dir: &Path,
    conn: &Connection,
    dek: &[u8; 32],
    reason: &str,
) -> Result<LocalCheckpointDto, String> {
    let dir = app_dir.join("checkpoints");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de checkpoints: {e}"))?;
    let json = crate::importer::export_backup_json(conn)?;
    let cipher = crypto::encrypt_e2ee_payload(dek, &json)?;
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!("cp_{now}");
    let path = dir.join(format!("{id}.json"));
    let meta_path = dir.join(format!("{id}.meta"));
    let payload = serde_json::json!({
        "id": id,
        "created_at": now,
        "reason": reason,
        "ciphertext_b64": cipher,
    });
    let bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    std::fs::write(&path, &bytes).map_err(|e| format!("Erro ao guardar checkpoint: {e}"))?;

    let size_bytes = bytes.len() as u64;
    let meta_payload = serde_json::json!({
        "id": id,
        "created_at": now,
        "reason": reason,
        "size_bytes": size_bytes,
    });
    if let Ok(meta_bytes) = serde_json::to_vec(&meta_payload) {
        let _ = std::fs::write(&meta_path, meta_bytes);
    }

    // Retain newest 5 checkpoints
    if let Ok(mut list) = list_local_checkpoints(app_dir) {
        if list.len() > 5 {
            for old in list.drain(5..) {
                let _ = std::fs::remove_file(dir.join(format!("{}.json", old.id)));
                let _ = std::fs::remove_file(dir.join(format!("{}.meta", old.id)));
            }
        }
    }

    Ok(LocalCheckpointDto {
        id,
        created_at: now,
        reason: reason.to_string(),
        size_bytes,
    })
}

pub fn list_local_checkpoints(app_dir: &Path) -> Result<Vec<LocalCheckpointDto>, String> {
    let dir = app_dir.join("checkpoints");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    let entries = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let meta_path = dir.join(format!("{stem}.meta"));
        let meta_raw = std::fs::read_to_string(&meta_path)
            .ok()
            .or_else(|| std::fs::read_to_string(&path).ok());

        if let Some(raw) = meta_raw {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let id = val["id"].as_str().unwrap_or("").to_string();
                let created_at = val["created_at"].as_i64().unwrap_or(0);
                let reason = val["reason"].as_str().unwrap_or("Pré-sincronização").to_string();
                let size_bytes = val["size_bytes"]
                    .as_u64()
                    .or_else(|| entry.metadata().ok().map(|m| m.len()))
                    .unwrap_or(raw.len() as u64);
                if !id.is_empty() {
                    items.push(LocalCheckpointDto {
                        id,
                        created_at,
                        reason,
                        size_bytes,
                    });
                }
            }
        }
    }
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(items)
}

pub fn restore_local_checkpoint(
    app_dir: &Path,
    conn: &mut Connection,
    dek: &[u8; 32],
    id: &str,
) -> Result<crate::importer::ImportSummary, String> {
    if id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err("Identificador de checkpoint inválido.".into());
    }
    let path = app_dir.join("checkpoints").join(format!("{id}.json"));
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Checkpoint não encontrado ({id}): {e}"))?;
    let val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let cipher = val["ciphertext_b64"]
        .as_str()
        .ok_or("Checkpoint corrompido (sem ciphertext).")?;
    let plain = crypto::decrypt_e2ee_payload(dek, cipher)?;
    // Safety net before restoring
    if count_active_local_records(conn) > 0 {
        let _ = save_local_checkpoint(app_dir, conn, dek, "Antes de restaurar checkpoint");
    }
    crate::importer::import_backup_json(conn, &plain)
}

fn persist_push_stage(
    conn: &Connection,
    snap: &SyncSnapshot,
    refreshed_auth: Option<&AuthResponse>,
    applied: &[AppliedItem],
    push_conflicts: &[DecryptedConflictItem],
    key_bundle_uploaded: bool,
    now: i64,
) -> Result<usize, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if let Some(auth) = refreshed_auth {
        set_meta(&tx, "access_token", &auth.access_token)?;
        set_meta(&tx, "refresh_token", &auth.refresh_token)?;
    }
    if key_bundle_uploaded {
        set_meta(&tx, "pending_key_bundle_upload", "0")?;
        set_meta(&tx, "key_bundle_conflict", "0")?;
    }

    for a in applied {
        let table = table_for_entity(&a.entity_type)?;
        let expected_ua = snap
            .dirty_plain
            .get(&(a.entity_type.clone(), a.sync_id.clone()))
            .map(|x| x.3)
            .unwrap_or(0);
        tx.execute(
            &format!(
                "UPDATE {table} SET base_revision = ?1, is_dirty = CASE WHEN updated_at = ?2 THEN 0 ELSE is_dirty END WHERE sync_id = ?3"
            ),
            params![a.new_revision, expected_ua, a.sync_id],
        )
        .map_err(|e| e.to_string())?;
    }

    let mut conflicts_created = 0usize;
    for c in push_conflicts {
        let local_opt = read_local_entity_json(&tx, &c.entity_type, &c.sync_id)?;
        if let Some((ref local_val, _, local_deleted_at, _)) = local_opt {
            if entities_semantically_equal(
                &c.entity_type,
                local_val,
                local_deleted_at,
                &c.remote_val,
                c.remote_deleted_at,
            ) {
                let table = table_for_entity(&c.entity_type)?;
                let expected_ua = snap
                    .dirty_plain
                    .get(&(c.entity_type.clone(), c.sync_id.clone()))
                    .map(|x| x.3)
                    .unwrap_or(0);
                tx.execute(
                    &format!(
                        "UPDATE {table} SET base_revision = ?1, is_dirty = CASE WHEN updated_at = ?2 THEN 0 ELSE is_dirty END WHERE sync_id = ?3"
                    ),
                    params![c.server_revision, expected_ua, c.sync_id],
                )
                .map_err(|e| e.to_string())?;
                resolve_unresolved_conflicts_for_entity(&tx, &c.entity_type, &c.sync_id)?;
                continue;
            }
        }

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
            &tx,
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

    // Prune resolved conflicts older than 30 days
    let prune_cutoff = chrono::Utc::now().timestamp_millis() - 30 * 24 * 60 * 60 * 1000;
    let _ = tx.execute(
        "DELETE FROM sync_conflicts WHERE resolved = 1 AND created_at < ?1",
        params![prune_cutoff],
    );

    tx.commit().map_err(|e| e.to_string())?;
    Ok(conflicts_created)
}

fn apply_pull_stage_conn(
    conn: &Connection,
    pushed_count: usize,
    mut conflicts_created: usize,
    pulled_items: Vec<DecryptedPullItem>,
    final_cursor: i64,
    now: i64,
) -> Result<SyncResultDto, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut pulled = 0usize;
    for item in pulled_items {
        let table = table_for_entity(&item.entity_type)?;
        let is_dirty_local: i32 = tx
            .query_row(
                &format!("SELECT is_dirty FROM {table} WHERE sync_id = ?1"),
                params![item.sync_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        if is_dirty_local == 1 {
            let local_opt = read_local_entity_json(&tx, &item.entity_type, &item.sync_id)?;
            if let Some((ref local_val, _, local_deleted_at, _)) = local_opt {
                if entities_semantically_equal(
                    &item.entity_type,
                    local_val,
                    local_deleted_at,
                    &item.remote_val,
                    item.deleted_at,
                ) {
                    apply_remote_entity_json(
                        &tx,
                        &item.entity_type,
                        &item.sync_id,
                        &item.remote_val,
                        item.revision,
                        item.updated_at,
                        item.deleted_at,
                    )?;
                    resolve_unresolved_conflicts_for_entity(&tx, &item.entity_type, &item.sync_id)?;
                    pulled += 1;
                    continue;
                }
            }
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
                &tx,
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
                &tx,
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

    set_meta(&tx, "last_revision", &final_cursor.to_string())?;
    // Prune resolved conflicts older than 30 days
    let prune_cutoff = chrono::Utc::now().timestamp_millis() - 30 * 24 * 60 * 60 * 1000;
    let _ = tx.execute(
        "DELETE FROM sync_conflicts WHERE resolved = 1 AND created_at < ?1",
        params![prune_cutoff],
    );

    tx.commit().map_err(|e| e.to_string())?;

    Ok(SyncResultDto {
        pushed: pushed_count,
        pulled,
        conflicts_created,
        latest_revision: final_cursor,
    })
}

fn apply_pull_stage(
    app: &AppHandle,
    conn: &Connection,
    pushed_count: usize,
    conflicts_created: usize,
    pulled_items: Vec<DecryptedPullItem>,
    final_cursor: i64,
    now: i64,
) -> Result<SyncResultDto, String> {
    let res = apply_pull_stage_conn(
        conn,
        pushed_count,
        conflicts_created,
        pulled_items,
        final_cursor,
        now,
    )?;

    if res.conflicts_created > 0 {
        let _ = app
            .notification()
            .builder()
            .title("Conflitos de Sincronização Detetados")
            .body(format!(
                "{} alteração(ões) offline precisam da tua escolha manual.",
                res.conflicts_created
            ))
            .show();
    }

    Ok(res)
}

fn apply_network_sync_output(
    app: &AppHandle,
    conn: &Connection,
    snap: &SyncSnapshot,
    out: NetworkSyncOutput,
) -> Result<SyncResultDto, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let conflicts_created = persist_push_stage(
        conn,
        snap,
        out.refreshed_auth.as_ref(),
        &out.applied,
        &out.push_conflicts,
        out.key_bundle_uploaded,
        now,
    )?;
    apply_pull_stage(
        app,
        conn,
        out.applied.len(),
        conflicts_created,
        out.pulled_items,
        out.final_cursor,
        now,
    )
}

pub fn sync_now(app: &AppHandle, conn: &Connection, dek: &[u8; 32]) -> Result<SyncResultDto, String> {
    let snap = collect_sync_snapshot(conn)?;
    let out = execute_network_sync(&snap, dek, false).map_err(|partial| {
        if !partial.applied.is_empty()
            || !partial.push_conflicts.is_empty()
            || partial.refreshed_auth.is_some()
            || partial.key_bundle_uploaded
        {
            let _ = persist_push_stage(
                conn,
                &snap,
                partial.refreshed_auth.as_ref(),
                &partial.applied,
                &partial.push_conflicts,
                partial.key_bundle_uploaded,
                chrono::Utc::now().timestamp_millis(),
            );
        }
        partial.message
    })?;
    apply_network_sync_output(app, conn, &snap, out)
}

/// Non-blocking DB lock sync: holds `state.db` only for quick snapshot/commit, NEVER during HTTP I/O.
pub fn sync_now_state(app: &AppHandle, state: &AppState) -> Result<SyncResultDto, String> {
    sync_now_state_with_options(app, state, false, false)
}

pub fn sync_now_state_with_options(
    app: &AppHandle,
    state: &AppState,
    is_background: bool,
    force_overwrite_older: bool,
) -> Result<SyncResultDto, String> {
    let _sync_guard = state.sync_lock.lock().map_err(|e| e.to_string())?;
    sync_now_locked(app, state, is_background, force_overwrite_older)
}

fn sync_if_remote_revision_newer(
    app: &AppHandle,
    state: &AppState,
    remote_rev: i64,
) -> Result<Option<SyncResultDto>, String> {
    let _sync_guard = state.sync_lock.lock().map_err(|e| e.to_string())?;
    if !can_auto_sync_now(state) {
        return Ok(None);
    }
    let current_rev = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        db_guard
            .as_ref()
            .and_then(|conn| get_meta(conn, "last_revision"))
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0)
    };
    if remote_rev <= current_rev {
        return Ok(None);
    }
    sync_now_locked(app, state, true, false).map(Some)
}

fn sync_now_locked(
    app: &AppHandle,
    state: &AppState,
    is_background: bool,
    force_overwrite_older: bool,
) -> Result<SyncResultDto, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let cfg_path = crate::commands::vault_config_path(&state.app_dir);

    let (snap, dek, local_meta, local_active) = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        let dek_guard = state.dek.lock().map_err(|e| e.to_string())?;
        let dek = *dek_guard.as_ref().ok_or("Chave de encriptação indisponível.")?;
        (
            collect_sync_snapshot_with_cfg(conn, Some(&cfg_path))?,
            dek,
            collect_local_meta_map(conn)?,
            count_active_local_records(conn),
        )
    };

    let out = match execute_network_sync(&snap, &dek, force_overwrite_older) {
        Ok(o) => o,
        Err(partial) => {
            if !partial.applied.is_empty()
                || !partial.push_conflicts.is_empty()
                || partial.refreshed_auth.is_some()
                || partial.key_bundle_uploaded
            {
                if let Ok(db_guard) = state.db.lock() {
                    if let Some(conn) = db_guard.as_ref() {
                        let _ = persist_push_stage(
                            conn,
                            &snap,
                            partial.refreshed_auth.as_ref(),
                            &partial.applied,
                            &partial.push_conflicts,
                            partial.key_bundle_uploaded,
                            now,
                        );
                    }
                }
            }
            let err = partial.message;
            let st = if err.contains("rede")
                || err.contains("timeout")
                || err.contains("ligação")
                || err.contains("contactar")
            {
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

    // Persist rotated tokens, applied pushes, and push conflicts BEFORE evaluating background pull safety brake
    let push_conflicts_created = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        persist_push_stage(
            conn,
            &snap,
            out.refreshed_auth.as_ref(),
            &out.applied,
            &out.push_conflicts,
            out.key_bundle_uploaded,
            now,
        )?
    };

    if is_background && !out.pulled_items.is_empty() {
        let dummy_summary = SyncSummaryResp {
            latest_revision: out.final_cursor,
            last_sync_at: None,
            last_sync_device: None,
            total_records: 0,
            active_records: 0,
            deleted_records: 0,
        };
        let preview = analyze_sync_preview(&dummy_summary, &snap, &local_meta, local_active, &out.pulled_items);
        if preview.remote_older_count > 0 || preview.pull_delete_count >= 3 {
            if let Ok(mut paused) = state.pause_auto_sync.lock() {
                *paused = true;
            }
            let msg = format!(
                "Sincronização automática pausada: {} registo(s) mais antigo(s) / {} eliminação(ões). Abre a pré-visualização para confirmar.",
                preview.remote_older_count, preview.pull_delete_count
            );
            let _ = app.emit(
                "sync-status",
                SyncStatusEvent {
                    state: "warning".into(),
                    message: msg.clone(),
                    timestamp: now,
                },
            );
            let _ = app
                .notification()
                .builder()
                .title("Proteção Anti-Regressão Ativada")
                .body(&msg)
                .show();
            return Err(msg);
        }
    }

    let res = {
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        let conn = db_guard.as_ref().ok_or("Cofre bloqueado.")?;
        if !out.pulled_items.is_empty() && local_active > 0 {
            let reason = if force_overwrite_older {
                "Pré-sincronização (forçada)"
            } else {
                "Pré-sincronização automática"
            };
            let _ = save_local_checkpoint(&state.app_dir, conn, &dek, reason);
        }
        apply_pull_stage(
            app,
            conn,
            out.applied.len(),
            push_conflicts_created,
            out.pulled_items,
            out.final_cursor,
            now,
        )?
    };

    if !is_background {
        if let Ok(mut paused) = state.pause_auto_sync.lock() {
            *paused = false;
        }
    }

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
    let rows: Vec<SyncConflictDto> = stmt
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
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut stale_ids = Vec::new();
    let mut remaining = Vec::with_capacity(rows.len());
    for c in rows {
        let is_equal = (|| -> Option<bool> {
            let local_str = c.local_value.as_deref()?;
            let remote_str = c.remote_value.as_deref()?;
            let local_val: Value = serde_json::from_str(local_str).ok()?;
            let wrapper: Value = serde_json::from_str(remote_str).ok()?;
            let remote_val = wrapper.get("entity")?;
            let remote_deleted = wrapper.get("deleted_at").and_then(|v| v.as_i64());
            let local_deleted = read_local_entity_json(conn, &c.entity_type, &c.entity_sync_id)
                .ok()
                .flatten()
                .and_then(|(_, _, da, _)| da);
            Some(entities_semantically_equal(
                &c.entity_type,
                &local_val,
                local_deleted,
                remote_val,
                remote_deleted,
            ))
        })()
        .unwrap_or(false);

        if is_equal {
            stale_ids.push(c.id);
        } else {
            remaining.push(c);
        }
    }

    for cid in stale_ids {
        let _ = conn.execute(
            "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
            params![cid],
        );
    }

    Ok(remaining)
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
    let stype = remote_val["type"]
        .as_str()
        .or_else(|| local_val["type"].as_str())
        .unwrap_or("D");
    let history_json = crate::commands::compute_history_json(&merged, stype);
    let mut out = remote_val.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.insert(
            "completed_dates_json".to_string(),
            Value::String(serde_json::to_string(&merged).unwrap_or_else(|_| "[]".into())),
        );
        obj.insert("history_json".to_string(), Value::String(history_json));
    }
    out
}

pub fn resolve_sync_conflicts(
    conn: &Connection,
    accepted_ids: Vec<i64>,
    rejected_ids: Vec<i64>,
    merged_streak_ids: Vec<i64>,
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for cid in accepted_ids {
        let row: Option<(String, String, Option<String>)> = tx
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
                apply_remote_entity_json(&tx, &entity_type, &sync_id, &wrapper["entity"], rev, ua, da)?;
            }
        }
        tx.execute(
            "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
            params![cid],
        )
        .map_err(|e| e.to_string())?;
    }

    for cid in merged_streak_ids {
        let row: Option<(String, String, Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT entity_type, entity_sync_id, local_value, remote_value FROM sync_conflicts WHERE id = ?1",
                params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .ok();

        let mut merged_ok = false;
        if let Some((entity_type, sync_id, Some(local_json), Some(remote_json))) = row {
            if entity_type == "streak" {
                if let (Ok(local_val), Ok(wrapper)) = (
                    serde_json::from_str::<Value>(&local_json),
                    serde_json::from_str::<Value>(&remote_json),
                ) {
                    let rev = wrapper["revision"].as_i64().unwrap_or(0);
                    let remote_deleted = wrapper["deleted_at"].as_i64();
                    let merged_val = merge_streak_dates_json(&local_val, &wrapper["entity"]);
                    let now = chrono::Utc::now().timestamp_millis();
                    apply_remote_entity_json(&tx, "streak", &sync_id, &merged_val, rev, now, remote_deleted)?;
                    tx.execute(
                        "UPDATE streaks SET is_dirty = 1 WHERE sync_id = ?1",
                        params![sync_id],
                    )
                    .map_err(|e| e.to_string())?;
                    merged_ok = true;
                }
            }
        }
        if merged_ok {
            tx.execute(
                "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
                params![cid],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    for cid in rejected_ids {
        let row: Option<(String, String, Option<String>)> = tx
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
                tx.execute(
                    &format!("UPDATE {table} SET base_revision = ?1, is_dirty = 1 WHERE sync_id = ?2"),
                    params![server_rev, sync_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.execute(
            "UPDATE sync_conflicts SET resolved = 1 WHERE id = ?1",
            params![cid],
        )
        .map_err(|e| e.to_string())?;
    }

    // Prune resolved conflicts older than 30 days
    let prune_cutoff = chrono::Utc::now().timestamp_millis() - 30 * 24 * 60 * 60 * 1000;
    let _ = tx.execute(
        "DELETE FROM sync_conflicts WHERE resolved = 1 AND created_at < ?1",
        params![prune_cutoff],
    );

    tx.commit().map_err(|e| e.to_string())?;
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
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut restored = 0usize;
    for rec in body.snapshot.records {
        let plain = crypto::decrypt_e2ee_payload(dek, &rec.ciphertext_b64)?;
        let val: Value = serde_json::from_str(&plain).map_err(|e| e.to_string())?;
        apply_remote_entity_json(
            &tx,
            &rec.entity_type,
            &rec.sync_id,
            &val,
            rec.revision,
            now,
            rec.deleted_at,
        )?;
        let table = table_for_entity(&rec.entity_type)?;
        tx.execute(
            &format!("UPDATE {table} SET is_dirty = 1 WHERE sync_id = ?1"),
            params![rec.sync_id],
        )
        .map_err(|e| e.to_string())?;
        restored += 1;
    }
    // Prune resolved conflicts older than 30 days
    let prune_cutoff = chrono::Utc::now().timestamp_millis() - 30 * 24 * 60 * 60 * 1000;
    let _ = tx.execute(
        "DELETE FROM sync_conflicts WHERE resolved = 1 AND created_at < ?1",
        params![prune_cutoff],
    );

    tx.commit().map_err(|e| e.to_string())?;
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

static DEBOUNCE_TX: OnceLock<mpsc::Sender<AppHandle>> = OnceLock::new();

fn can_auto_sync_now(state: &AppState) -> bool {
    let paused = state
        .pause_auto_sync
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if paused {
        return false;
    }
    if let (Ok(db_guard), Ok(dek_guard)) = (state.db.lock(), state.dek.lock()) {
        if let (Some(conn), Some(_)) = (db_guard.as_ref(), dek_guard.as_ref()) {
            let cfg = get_sync_config(conn);
            return cfg.is_authenticated && !cfg.server_url.is_empty() && !cfg.key_bundle_conflict;
        }
    }
    false
}

pub fn schedule_debounced_sync(app: AppHandle) {
    let tx = DEBOUNCE_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<AppHandle>();
        std::thread::spawn(move || {
            let quiet = Duration::from_millis(450);
            while let Ok(mut pending_app) = rx.recv() {
                loop {
                    match rx.recv_timeout(quiet) {
                        Ok(newer) => pending_app = newer,
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }
                let state = pending_app.state::<AppState>();
                if !can_auto_sync_now(&state) {
                    continue;
                }
                if let Ok(res) = sync_now_state_with_options(&pending_app, &state, true, false) {
                    let _ = pending_app.emit("sync-completed", res);
                }
            }
        });
        tx
    });
    let _ = tx.send(app);
}

pub fn start_realtime_sync_listener(app: AppHandle) {
    use std::io::{BufRead, BufReader};
    std::thread::spawn(move || {
        let sse_client = match Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .tcp_keepalive(Some(Duration::from_secs(30)))
            .build()
        {
            Ok(c) => c,
            Err(_) => return,
        };

        let mut backoff_secs = 2u64;
        loop {
            let state = app.state::<AppState>();
            if !can_auto_sync_now(&state) {
                std::thread::sleep(std::time::Duration::from_secs(1));
                backoff_secs = 2;
                continue;
            }

            let creds: Option<(String, String, i64)> = {
                if let Ok(db_guard) = state.db.lock() {
                    if let Some(conn) = db_guard.as_ref() {
                        let base = get_meta(conn, "server_url").unwrap_or_default();
                        let mut tok = get_meta(conn, "access_token").unwrap_or_default();
                        let rev = get_meta(conn, "last_revision")
                            .and_then(|v| v.parse::<i64>().ok())
                            .unwrap_or(0);
                        if tok.is_empty() && !base.is_empty() {
                            if let Ok(new_tok) = refresh_access_token(conn, &base) {
                                tok = new_tok;
                            }
                        }
                        if !base.is_empty() && !tok.is_empty() {
                            Some((base, tok, rev))
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            };

            let Some((base, tok, mut local_rev)) = creds else {
                std::thread::sleep(std::time::Duration::from_secs(1));
                continue;
            };

            match sse_client
                .get(format!("{base}/sync/events"))
                .bearer_auth(&tok)
                .send()
            {
                Ok(resp) if resp.status().is_success() => {
                    backoff_secs = 2;
                    // Catch up any changes that happened while offline or before SSE connected
                    if can_auto_sync_now(&state) {
                        if let Ok(res) = sync_now_state_with_options(&app, &state, true, false) {
                            local_rev = local_rev.max(res.latest_revision);
                            if res.pulled > 0 || res.conflicts_created > 0 {
                                let _ = app.emit("sync-completed", res);
                            }
                        }
                    }
                    let mut reader = BufReader::new(resp);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let trimmed = line.trim();
                                if let Some(json_str) = trimmed.strip_prefix("data:") {
                                    if let Ok(val) = serde_json::from_str::<Value>(json_str.trim()) {
                                        let remote_rev = val["latestRevision"].as_i64().unwrap_or(0);
                                        if let Ok(db_guard) = state.db.lock() {
                                            if let Some(conn) = db_guard.as_ref() {
                                                if let Some(cur) = get_meta(conn, "last_revision")
                                                    .and_then(|v| v.parse::<i64>().ok())
                                                {
                                                    local_rev = local_rev.max(cur);
                                                }
                                            }
                                        }
                                        if remote_rev > local_rev && can_auto_sync_now(&state) {
                                            if let Ok(Some(res)) = sync_if_remote_revision_newer(&app, &state, remote_rev) {
                                                local_rev = local_rev.max(res.latest_revision);
                                                let _ = app.emit("sync-completed", res);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(resp) if resp.status().as_u16() == 401 => {
                    let refreshed_ok = if let Ok(db_guard) = state.db.lock() {
                        if let Some(conn) = db_guard.as_ref() {
                            refresh_access_token(conn, &base).is_ok()
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    if refreshed_ok {
                        backoff_secs = 2;
                        std::thread::sleep(std::time::Duration::from_secs(1));
                    } else {
                        std::thread::sleep(std::time::Duration::from_secs(backoff_secs));
                        backoff_secs = (backoff_secs * 2).min(60);
                    }
                }
                _ => {
                    std::thread::sleep(std::time::Duration::from_secs(backoff_secs));
                    backoff_secs = (backoff_secs * 2).min(15);
                }
            }
        }
    });
}

pub fn start_auto_sync_scheduler(app: AppHandle) {
    start_realtime_sync_listener(app.clone());

    std::thread::spawn(move || {
        // Short initial delay so login preview can open on fresh sign-in before fallback polling
        std::thread::sleep(std::time::Duration::from_secs(8));

        loop {
            let state = app.state::<AppState>();
            if can_auto_sync_now(&state) {
                if let Ok(res) = sync_now_state_with_options(&app, &state, true, false) {
                    let _ = app.emit("sync-completed", res);
                }
            }

            // Fallback safety poll every 25 seconds (SSE handles instant updates)
            std::thread::sleep(std::time::Duration::from_secs(25));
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

        let (dates_json, history_json, base_rev, dirty): (String, String, i64, i32) = conn
            .query_row(
                "SELECT completed_dates_json, history_json, base_revision, is_dirty FROM streaks WHERE sync_id = 's-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        let parsed: Vec<i64> = serde_json::from_str(&dates_json).unwrap();
        assert_eq!(parsed.len(), 3);
        assert!(parsed.contains(&d1) && parsed.contains(&d2) && parsed.contains(&d3));
        assert_ne!(history_json, "[]");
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

    #[test]
    fn normalize_server_url_adds_http_and_trims() {
        assert_eq!(normalize_server_url("  100.64.0.10:8443/ "), "http://100.64.0.10:8443");
        assert_eq!(normalize_server_url("https://casaos.ts.net///"), "https://casaos.ts.net");
        assert_eq!(normalize_server_url("   "), "");
    }

    #[test]
    fn checkpoint_encrypt_list_and_restore_roundtrip() {
        let mut db = setup_mem_db();
        let dek = random_bytes::<32>();
        db.conn
            .execute(
                "INSERT INTO tasks (sync_id, name, is_completed, priority, updated_at, is_dirty)
                 VALUES ('t-cp', 'Estudar Rust', 0, 2, 1000, 0)",
                [],
            )
            .unwrap();

        let cp = save_local_checkpoint(&db.dir, &db.conn, &dek, "Teste checkpoint").unwrap();
        assert!(db.dir.join("checkpoints").join(format!("{}.meta", cp.id)).exists());
        let list = list_local_checkpoints(&db.dir).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, cp.id);
        assert_eq!(list[0].reason, "Teste checkpoint");

        // Simulate bad sync deleting the task locally
        db.conn
            .execute("UPDATE tasks SET deleted_at = 2000 WHERE sync_id = 't-cp'", [])
            .unwrap();

        let restored = restore_local_checkpoint(&db.dir, &mut db.conn, &dek, &cp.id).unwrap();
        assert_eq!(restored.tasks, 1);

        let (deleted_at, dirty): (Option<i64>, i32) = db
            .conn
            .query_row(
                "SELECT deleted_at, is_dirty FROM tasks WHERE sync_id = 't-cp'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(deleted_at, None);
        assert_eq!(dirty, 1);
    }

    #[test]
    fn analyze_preview_flags_older_remote_and_bulk_deletes() {
        let summary = SyncSummaryResp {
            latest_revision: 12,
            last_sync_at: Some(9_000),
            last_sync_device: Some("Pixel".into()),
            total_records: 5,
            active_records: 2,
            deleted_records: 3,
        };
        let snap = SyncSnapshot {
            base: "http://localhost:8443".into(),
            access_token: "t".into(),
            refresh_token: "r".into(),
            since_rev: 5,
            device_name: "Desktop".into(),
            dirty_plain: HashMap::new(),
            pending_key_bundle: None,
        };
        let mut local_meta = HashMap::new();
        local_meta.insert(
            ("streak".to_string(), "s-1".to_string()),
            LocalEntitySummary {
                updated_at: 500_000,
                deleted_at: None,
                is_dirty: 0,
            },
        );
        for i in 1..=3 {
            local_meta.insert(
                ("task".to_string(), format!("t-{i}")),
                LocalEntitySummary {
                    updated_at: 500_000,
                    deleted_at: None,
                    is_dirty: 0,
                },
            );
        }
        let mut pulled = vec![DecryptedPullItem {
            entity_type: "streak".into(),
            sync_id: "s-1".into(),
            revision: 9,
            remote_val: serde_json::json!({ "name": "Corrida", "type": "D", "completed_dates_json": "[]" }),
            updated_at: 100_000, // >60s older than local 500_000!
            deleted_at: None,
        }];
        for i in 1..=3 {
            pulled.push(DecryptedPullItem {
                entity_type: "task".into(),
                sync_id: format!("t-{i}"),
                revision: 9 + i as i64,
                remote_val: serde_json::json!({ "name": format!("Task {i}") }),
                updated_at: 600_000,
                deleted_at: Some(600_000),
            });
        }
        let preview = analyze_sync_preview(&summary, &snap, &local_meta, 4, &pulled);
        assert_eq!(preview.remote_older_count, 1);
        assert_eq!(preview.pull_delete_count, 3);
        assert_eq!(preview.risk_warnings.len(), 2);
        assert_eq!(preview.last_sync_device.as_deref(), Some("Pixel"));

        // Dirty local item edited later than server must count ONLY as conflict, not remote_older
        let mut dirty_meta = HashMap::new();
        dirty_meta.insert(
            ("streak".to_string(), "s-1".to_string()),
            LocalEntitySummary {
                updated_at: 500_000,
                deleted_at: None,
                is_dirty: 1,
            },
        );
        let conflict_only = analyze_sync_preview(&summary, &snap, &dirty_meta, 1, &pulled[..1]);
        assert_eq!(conflict_only.conflict_count, 1);
        assert_eq!(conflict_only.remote_older_count, 0);
        assert_eq!(conflict_only.risk_warnings.len(), 1);
    }

    #[test]
    fn pending_key_bundle_snapshot_and_partial_push_stage_persist() {
        let db = setup_mem_db();
        let dek = random_bytes::<32>();
        let cfg_path = db.dir.join("vault.json");
        let _ = crate::crypto::create_vault(&cfg_path, "testpass123").unwrap();

        set_meta(&db.conn, "server_url", "http://localhost:8443").unwrap();
        set_meta(&db.conn, "refresh_token", "rt-1").unwrap();
        mark_pending_key_bundle_upload(&db.conn, true).unwrap();

        db.conn
            .execute(
                "INSERT INTO tasks (sync_id, name, is_completed, priority, updated_at, is_dirty)
                 VALUES ('t-partial', 'Chunk 1', 0, 3, 5555, 1)",
                [],
            )
            .unwrap();

        let snap = collect_sync_snapshot_with_cfg(&db.conn, Some(&cfg_path)).unwrap();
        assert!(snap.pending_key_bundle.is_some());
        let _ = &dek;

        let applied = vec![AppliedItem {
            entity_type: "task".into(),
            sync_id: "t-partial".into(),
            new_revision: 11,
        }];
        persist_push_stage(&db.conn, &snap, None, &applied, &[], true, 6000).unwrap();

        assert_eq!(
            get_meta(&db.conn, "pending_key_bundle_upload").as_deref(),
            Some("0")
        );
        let (rev, dirty): (i64, i32) = db
            .conn
            .query_row(
                "SELECT base_revision, is_dirty FROM tasks WHERE sync_id = 't-partial'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(rev, 11);
        assert_eq!(dirty, 0);
    }

    #[test]
    fn entities_semantically_equal_ignores_derived_history_and_blank_strings() {
        let local_streak = serde_json::json!({
            "sync_id": "s-1",
            "name": "Água",
            "type": "D",
            "is_archived": false,
            "order_index": 0,
            "remind_hour": 9,
            "remind_minute": 0,
            "tag": "",
            "completed_dates_json": "[1700000000000, 1700172800000]",
            "notify_days_json": "[3,1]",
            "history_json": "[{\"count\":1}]"
        });
        let remote_streak = serde_json::json!({
            "sync_id": "s-1",
            "name": "Água",
            "type": "D",
            "is_archived": false,
            "order_index": 0,
            "remind_hour": 9,
            "remind_minute": 0,
            "tag": null,
            "completed_dates_json": "[1700172800000, 1700000000000]",
            "notify_days_json": "[1,3]",
            "history_json": "[]"
        });
        assert!(entities_semantically_equal(
            "streak",
            &local_streak,
            None,
            &remote_streak,
            None
        ));

        let mut modified = remote_streak.clone();
        modified["name"] = serde_json::json!("Água 2L");
        assert!(!entities_semantically_equal(
            "streak",
            &local_streak,
            None,
            &modified,
            None
        ));
    }

    #[test]
    fn persist_push_stage_skips_conflict_when_payloads_equal() {
        let db = setup_mem_db();
        set_meta(&db.conn, "server_url", "http://localhost:8443").unwrap();
        set_meta(&db.conn, "refresh_token", "rt-1").unwrap();

        db.conn
            .execute(
                "INSERT INTO tasks (sync_id, name, is_completed, priority, updated_at, base_revision, is_dirty)
                 VALUES ('t-eq', 'Rever PR', 1, 4, 5000, 2, 1)",
                [],
            )
            .unwrap();
        upsert_conflict(&db.conn, "task", "t-eq", "rev:2", "old", Some("{}"), "{}", 4000).unwrap();

        let snap = collect_sync_snapshot(&db.conn).unwrap();
        let (local_val, _, _, _) = read_local_entity_json(&db.conn, "task", "t-eq")
            .unwrap()
            .unwrap();
        let conflicts = vec![DecryptedConflictItem {
            entity_type: "task".into(),
            sync_id: "t-eq".into(),
            server_revision: 9,
            remote_val: local_val,
            remote_updated_at: 5100,
            remote_deleted_at: None,
        }];

        let created = persist_push_stage(&db.conn, &snap, None, &[], &conflicts, false, 6000).unwrap();
        assert_eq!(created, 0);

        let unresolved: i64 = db
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_conflicts WHERE entity_sync_id = 't-eq' AND resolved = 0",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(unresolved, 0);

        let (base_rev, dirty): (i64, i32) = db
            .conn
            .query_row(
                "SELECT base_revision, is_dirty FROM tasks WHERE sync_id = 't-eq'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(base_rev, 9);
        assert_eq!(dirty, 0);
    }

    #[test]
    fn apply_pull_stage_skips_conflict_when_dirty_local_matches_remote() {
        let db = setup_mem_db();
        db.conn
            .execute(
                "INSERT INTO lists (sync_id, name, content, is_pinned, order_index, is_archived, updated_at, base_revision, is_dirty)
                 VALUES ('l-eq', 'Notas', '<p>Ola</p>', 1, 0, 0, 7000, 3, 1)",
                [],
            )
            .unwrap();
        let (local_val, _, _, _) = read_local_entity_json(&db.conn, "list", "l-eq")
            .unwrap()
            .unwrap();

        let pulled = vec![DecryptedPullItem {
            entity_type: "list".into(),
            sync_id: "l-eq".into(),
            revision: 12,
            remote_val: local_val,
            updated_at: 7100,
            deleted_at: None,
        }];

        let res = apply_pull_stage_conn(&db.conn, 0, 0, pulled, 12, 8000).unwrap();
        assert_eq!(res.conflicts_created, 0);
        assert_eq!(res.pulled, 1);

        let (base_rev, dirty): (i64, i32) = db
            .conn
            .query_row(
                "SELECT base_revision, is_dirty FROM lists WHERE sync_id = 'l-eq'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(base_rev, 12);
        assert_eq!(dirty, 0);
    }

    #[test]
    fn get_sync_conflicts_auto_resolves_legacy_semantically_equal_entries() {
        let db = setup_mem_db();
        db.conn
            .execute(
                "INSERT INTO lists (sync_id, name, content, is_pinned, order_index, is_archived, checklist_json, updated_at, base_revision, is_dirty)
                 VALUES ('l-legacy', 'Compras', '<p>Lista</p>', 1, 0, 0, '[{\"sync_id\":\"c1\",\"text\":\"Leite\",\"is_checked\":true,\"order_index\":0}]', 9000, 4, 1)",
                [],
            )
            .unwrap();
        let (local_val, _, _, _) = read_local_entity_json(&db.conn, "list", "l-legacy")
            .unwrap()
            .unwrap();
        let remote_wrapper = serde_json::json!({
            "entity": local_val,
            "revision": 5,
            "updated_at": 9100,
            "deleted_at": null
        });
        upsert_conflict(
            &db.conn,
            "list",
            "l-legacy",
            "rev:5",
            "legacy equal",
            Some(&local_val.to_string()),
            &remote_wrapper.to_string(),
            9200,
        )
        .unwrap();

        let visible = get_sync_conflicts(&db.conn).unwrap();
        assert_eq!(visible.len(), 0);
        let unresolved_count: i64 = db
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_conflicts WHERE resolved = 0",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(unresolved_count, 0);
    }
}
