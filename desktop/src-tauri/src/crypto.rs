use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use keyring::Entry;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use uuid::Uuid;

const KEYRING_SERVICE: &str = "pt.ipt.mystreaks.desktop";
const KEYRING_USER: &str = "local_dek";
const NONCE_LEN: usize = 12;

/// Fixed namespace UUID for deterministic `sync_id` generation when importing legacy JSON backups.
const MYSTREAKS_NAMESPACE: Uuid = Uuid::from_bytes([
    0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1,
    0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8,
]);

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VaultConfig {
    pub salt_b64: String,
    pub wrapped_dek_pw_b64: String,
    pub recovery_salt_b64: String,
    pub wrapped_dek_recovery_b64: String,
    pub auto_unlock_enabled: bool,
}

pub fn deterministic_sync_id(entity_type: &str, natural_key: &str) -> String {
    let input = format!("{}:{}", entity_type, natural_key.trim().to_lowercase());
    Uuid::new_v5(&MYSTREAKS_NAMESPACE, input.as_bytes()).to_string()
}

pub fn zeroize_slice(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        // Volatile write prevents dead-store elimination so key material is wiped from RAM
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    rand::thread_rng().fill_bytes(&mut buf);
    buf
}

fn derive_kek(secret: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let params = Params::new(65536, 3, 1, Some(32))
        .map_err(|e| format!("Argon2 params error: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon2
        .hash_password_into(secret.as_bytes(), salt, &mut key)
        .map_err(|e| format!("Argon2 key derivation failed: {e}"))?;
    Ok(key)
}

fn wrap_key(dek: &[u8; 32], kek: &[u8; 32]) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|e| format!("Cipher init error: {e}"))?;
    let nonce_bytes = random_bytes::<NONCE_LEN>();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, dek.as_ref())
        .map_err(|e| format!("Key wrap encryption failed: {e}"))?;

    let mut payload = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(B64.encode(payload))
}

fn unwrap_key(wrapped_b64: &str, kek: &[u8; 32]) -> Result<[u8; 32], String> {
    let payload = B64
        .decode(wrapped_b64)
        .map_err(|e| format!("Base64 decode error: {e}"))?;
    if payload.len() <= NONCE_LEN {
        return Err("Invalid wrapped key payload".into());
    }
    let (nonce_bytes, ciphertext) = payload.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|e| format!("Cipher init error: {e}"))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "Password ou chave de recuperação incorreta.".to_string())?;

    if plain.len() != 32 {
        return Err("Unwrapped DEK has unexpected length".into());
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&plain);
    let mut plain_mut = plain;
    zeroize_slice(&mut plain_mut);
    Ok(dek)
}

pub fn format_recovery_key(raw: &[u8; 32]) -> String {
    let hex_str = hex::encode_upper(raw);
    hex_str
        .as_bytes()
        .chunks(4)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-")
}

pub fn create_vault(config_path: &Path, master_password: &str) -> Result<([u8; 32], String), String> {
    let dek = random_bytes::<32>();
    let pw_salt = random_bytes::<16>();
    let mut pw_kek = derive_kek(master_password, &pw_salt)?;
    let wrapped_dek_pw_b64 = wrap_key(&dek, &pw_kek)?;
    zeroize_slice(&mut pw_kek);

    let mut recovery_raw = random_bytes::<32>();
    let recovery_key = format_recovery_key(&recovery_raw);
    zeroize_slice(&mut recovery_raw);
    let recovery_salt = random_bytes::<16>();
    let mut recovery_kek = derive_kek(&recovery_key, &recovery_salt)?;
    let wrapped_dek_recovery_b64 = wrap_key(&dek, &recovery_kek)?;
    zeroize_slice(&mut recovery_kek);

    let cfg = VaultConfig {
        salt_b64: B64.encode(pw_salt),
        wrapped_dek_pw_b64,
        recovery_salt_b64: B64.encode(recovery_salt),
        wrapped_dek_recovery_b64,
        auto_unlock_enabled: true,
    };

    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create app dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| format!("Failed to write vault config: {e}"))?;

    let _ = save_dek_to_keyring(&dek);
    Ok((dek, recovery_key))
}

pub fn unlock_with_password(config_path: &Path, master_password: &str) -> Result<[u8; 32], String> {
    let raw = fs::read_to_string(config_path).map_err(|e| format!("Vault config missing: {e}"))?;
    let cfg: VaultConfig = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let salt = B64.decode(&cfg.salt_b64).map_err(|e| e.to_string())?;
    let mut kek = derive_kek(master_password, &salt)?;
    let dek = unwrap_key(&cfg.wrapped_dek_pw_b64, &kek);
    zeroize_slice(&mut kek);
    let dek = dek?;

    if cfg.auto_unlock_enabled {
        let _ = save_dek_to_keyring(&dek);
    }
    Ok(dek)
}

pub fn change_master_password(
    config_path: &Path,
    current_password: &str,
    new_password: &str,
) -> Result<(), String> {
    if new_password.len() < 8 {
        return Err("A nova Master Password deve ter pelo menos 8 caracteres.".into());
    }
    let raw = fs::read_to_string(config_path).map_err(|e| format!("Vault config missing: {e}"))?;
    let mut cfg: VaultConfig = serde_json::from_str(&raw).map_err(|e| e.to_string())?;

    let old_salt = B64.decode(&cfg.salt_b64).map_err(|e| e.to_string())?;
    let mut old_kek = derive_kek(current_password, &old_salt)?;
    let dek_res = unwrap_key(&cfg.wrapped_dek_pw_b64, &old_kek);
    zeroize_slice(&mut old_kek);
    let mut dek = dek_res?;

    let new_salt = random_bytes::<16>();
    let mut new_kek = derive_kek(new_password, &new_salt)?;
    let new_wrapped = wrap_key(&dek, &new_kek);
    zeroize_slice(&mut new_kek);
    zeroize_slice(&mut dek);
    let new_wrapped = new_wrapped?;

    cfg.salt_b64 = B64.encode(new_salt);
    cfg.wrapped_dek_pw_b64 = new_wrapped;

    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| format!("Failed to update vault config: {e}"))?;
    Ok(())
}

pub fn read_vault_config(config_path: &Path) -> Result<VaultConfig, String> {
    let raw = fs::read_to_string(config_path).map_err(|e| format!("Vault config missing: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

pub fn recover_vault_with_recovery_key(
    config_path: &Path,
    recovery_key: &str,
    new_password: &str,
) -> Result<[u8; 32], String> {
    if new_password.len() < 8 {
        return Err("A nova Master Password deve ter pelo menos 8 caracteres.".into());
    }
    let mut cfg = read_vault_config(config_path)?;
    let normalized_rk = recovery_key.trim().to_uppercase();
    let rec_salt = B64.decode(&cfg.recovery_salt_b64).map_err(|e| e.to_string())?;
    let mut rec_kek = derive_kek(&normalized_rk, &rec_salt)?;
    let dek_res = unwrap_key(&cfg.wrapped_dek_recovery_b64, &rec_kek);
    zeroize_slice(&mut rec_kek);
    let dek = dek_res?;

    let new_salt = random_bytes::<16>();
    let mut new_kek = derive_kek(new_password, &new_salt)?;
    let wrapped_pw = wrap_key(&dek, &new_kek);
    zeroize_slice(&mut new_kek);
    cfg.salt_b64 = B64.encode(new_salt);
    cfg.wrapped_dek_pw_b64 = wrapped_pw?;

    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| format!("Failed to write vault config: {e}"))?;

    if cfg.auto_unlock_enabled {
        let _ = save_dek_to_keyring(&dek);
    }
    Ok(dek)
}

pub fn restore_vault_from_bundle(
    config_path: &Path,
    mut bundle: VaultConfig,
    secret: &str,
    use_recovery_key: bool,
    new_password: Option<&str>,
) -> Result<[u8; 32], String> {
    let dek = if use_recovery_key {
        let normalized_rk = secret.trim().to_uppercase();
        let rec_salt = B64
            .decode(&bundle.recovery_salt_b64)
            .map_err(|e| e.to_string())?;
        let mut rec_kek = derive_kek(&normalized_rk, &rec_salt)?;
        let dek_res = unwrap_key(&bundle.wrapped_dek_recovery_b64, &rec_kek);
        zeroize_slice(&mut rec_kek);
        let dek = dek_res?;

        if let Some(pw) = new_password {
            if pw.len() < 8 {
                return Err("A nova Master Password deve ter pelo menos 8 caracteres.".into());
            }
            let new_salt = random_bytes::<16>();
            let mut new_kek = derive_kek(pw, &new_salt)?;
            let wrapped = wrap_key(&dek, &new_kek);
            zeroize_slice(&mut new_kek);
            bundle.salt_b64 = B64.encode(new_salt);
            bundle.wrapped_dek_pw_b64 = wrapped?;
        }
        dek
    } else {
        let salt = B64.decode(&bundle.salt_b64).map_err(|e| e.to_string())?;
        let mut kek = derive_kek(secret, &salt)?;
        let dek_res = unwrap_key(&bundle.wrapped_dek_pw_b64, &kek);
        zeroize_slice(&mut kek);
        dek_res?
    };

    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create app dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| format!("Failed to write vault config: {e}"))?;

    if bundle.auto_unlock_enabled {
        let _ = save_dek_to_keyring(&dek);
    }
    Ok(dek)
}

pub fn save_dek_to_keyring(dek: &[u8; 32]) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    entry
        .set_password(&hex::encode(dek))
        .map_err(|e| format!("Keyring store error: {e}"))
}

pub fn load_dek_from_keyring() -> Option<[u8; 32]> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()?;
    let hex_str = entry.get_password().ok()?;
    let bytes = hex::decode(hex_str).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&bytes);
    Some(dek)
}

pub fn clear_dek_from_keyring() {
    if let Ok(entry) = Entry::new(KEYRING_SERVICE, KEYRING_USER) {
        let _ = entry.delete_credential();
    }
}

pub fn set_auto_unlock_enabled(
    config_path: &Path,
    dek: Option<&[u8; 32]>,
    enabled: bool,
) -> Result<bool, String> {
    let mut cfg = read_vault_config(config_path)?;
    cfg.auto_unlock_enabled = enabled;
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| format!("Failed to update vault config: {e}"))?;
    if enabled {
        if let Some(d) = dek {
            let _ = save_dek_to_keyring(d);
        }
    } else {
        clear_dek_from_keyring();
    }
    Ok(enabled)
}

pub fn encrypt_e2ee_payload(dek: &[u8; 32], plaintext: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(dek).map_err(|e| format!("Cipher init error: {e}"))?;
    let nonce_bytes = random_bytes::<NONCE_LEN>();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| format!("E2EE encrypt failed: {e}"))?;
    let mut payload = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(B64.encode(payload))
}

pub fn decrypt_e2ee_payload(dek: &[u8; 32], ciphertext_b64: &str) -> Result<String, String> {
    let payload = B64
        .decode(ciphertext_b64)
        .map_err(|e| format!("Base64 decode error: {e}"))?;
    if payload.len() <= NONCE_LEN {
        return Err("Invalid E2EE payload".into());
    }
    let (nonce_bytes, ciphertext) = payload.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new_from_slice(dek).map_err(|e| format!("Cipher init error: {e}"))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "Falha ao decifrar registo E2EE (DEK incorreta?).".to_string())?;
    String::from_utf8(plain).map_err(|e| format!("UTF-8 decode error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_sync_id_is_stable_and_normalized() {
        let a = deterministic_sync_id("streak", "  Ler 20 Páginas ");
        let b = deterministic_sync_id("streak", "ler 20 páginas");
        let c = deterministic_sync_id("task", "ler 20 páginas");
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn vault_create_unlock_and_change_password() {
        let dir = std::env::temp_dir().join(format!("mystreaks_test_{}", Uuid::new_v4()));
        let cfg_path = dir.join("vault.json");

        let (dek_initial, recovery) = create_vault(&cfg_path, "PasswordInicial123").unwrap();
        assert!(!recovery.is_empty());

        let dek_unlocked = unlock_with_password(&cfg_path, "PasswordInicial123").unwrap();
        assert_eq!(dek_initial, dek_unlocked);

        // Wrong password must fail
        assert!(unlock_with_password(&cfg_path, "Errada123").is_err());

        // Change password with wrong current password must fail
        assert!(change_master_password(&cfg_path, "Errada123", "NovaPassword456").is_err());

        // Change password with valid current password must succeed and preserve DEK
        change_master_password(&cfg_path, "PasswordInicial123", "NovaPassword456").unwrap();
        assert!(unlock_with_password(&cfg_path, "PasswordInicial123").is_err());
        let dek_after_change = unlock_with_password(&cfg_path, "NovaPassword456").unwrap();
        assert_eq!(dek_initial, dek_after_change);

        // Recover with Recovery Key & set third password
        let dek_recovered =
            recover_vault_with_recovery_key(&cfg_path, &recovery, "RecoveredPass789").unwrap();
        assert_eq!(dek_initial, dek_recovered);
        let dek_third = unlock_with_password(&cfg_path, "RecoveredPass789").unwrap();
        assert_eq!(dek_initial, dek_third);

        // Cross-device bundle restore on a fresh directory
        let bundle = read_vault_config(&cfg_path).unwrap();
        let dir2 = std::env::temp_dir().join(format!("mystreaks_restore_{}", Uuid::new_v4()));
        let cfg_path2 = dir2.join("vault.json");
        let dek_restored =
            restore_vault_from_bundle(&cfg_path2, bundle, &recovery, true, Some("PC2Pass999"))
                .unwrap();
        assert_eq!(dek_initial, dek_restored);
        assert_eq!(
            dek_initial,
            unlock_with_password(&cfg_path2, "PC2Pass999").unwrap()
        );

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(dir2);
    }
}
