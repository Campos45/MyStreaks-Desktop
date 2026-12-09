# MyStreaks E2EE Sync Protocol v1

Contrato exato de sincronização Zero-Knowledge partilhado entre o **Servidor CasaOS (`server/`)**, a **App Desktop (`desktop/`)** e a **App Android (`MyStreaks`)**.

---

## 1. Rede & Autenticação

- **Transporte:** Exclusivamente via **Tailscale** (`http://<TAILSCALE_IP>:8443` ou HTTPS via `tailscale serve`).
- **Google OAuth + Allowlist:**
  - `GET /auth/config` → `{ "googleClientId": "<web_id>", "desktopClientId": "<desktop_id>" }`
  - `POST /auth/google` → `{ "idToken": "<google_id_token>", "deviceName": "<nome>" }`
  - `POST /auth/google-code` → `{ "code", "codeVerifier", "redirectUri", "deviceName" }` (troca PKCE no servidor usando `GOOGLE_CLIENT_SECRET`)
  - Resposta: `{ "accessToken": "<jwt_15m>", "refreshToken": "<token_30d>", "userId": "<uuid>", "email": "<email>" }`
- **Renovação & Dispositivos:**
  - `POST /auth/refresh` → `{ "refreshToken": "<token_30d>" }` (tolerância concorrente de 30s + revalidação contínua da allowlist)
  - `POST /auth/logout`, `GET /auth/devices`, `DELETE /auth/devices/:id`

---

## 2. Criptografia Zero-Knowledge (Cliente)

1. **Derivação de KEK (`Argon2id`):**
   - `memory = 65536 KiB`, `iterations = 3`, `parallelism = 1`, `output = 32 bytes`, `salt = 16 bytes`.
2. **Encriptação de Registos (`AES-256-GCM`):**
   - `ciphertextB64 = Base64(nonce_12_bytes || ciphertext_plus_16_byte_tag)`
   - O `VaultConfig` (`salt_b64`, `wrapped_dek_pw_b64`, `recovery_salt_b64`, `wrapped_dek_recovery_b64`) pode ser guardado/obtido no servidor via `PUT /auth/key-bundle` (com `?overwrite=false` para evitar sobrescrita acidental) e `GET /auth/key-bundle`.
3. **UUID v5 Determinístico (para importação sem duplicados):**
   - Namespace UUID: `6ba7b810-9dad-11d1-80b4-00c04fd430c8`
   - Input: `"{entity_type}:{natural_key.trim().toLowerCase()}"`

---

## 3. Endpoints de Sincronização

### `POST /sync/push` (`Authorization: Bearer <accessToken>`)
```json
{
  "records": [
    {
      "entityType": "streak | task | list | tag | diary",
      "syncId": "uuid",
      "baseRevision": 0,
      "ciphertextB64": "<AES-256-GCM base64>",
      "updatedAt": 1733702400000,
      "deletedAt": null
    }
  ]
}
```
Resposta:
- `applied`: `[{ entityType, syncId, newRevision }]` → atualizar `base_revision = newRevision` e `is_dirty = 0`.
- `conflicts`: `[{ entityType, syncId, serverRevision, remoteCiphertextB64, remoteUpdatedAt, remoteDeletedAt }]` → decifrar `remoteCiphertextB64` e registar em `sync_conflicts` (deduplicado por entidade enquanto não resolvido) para escolha manual com checkboxes (ou fusão *set-union* para `streak`).

### `GET /sync/pull?since_revision=N&limit=200` (`Authorization: Bearer <accessToken>`)
- Devolve `{ "records": [...], "latestRevision": N, "lastReturnedRevision": M, "hasMore": bool }`.
- Se `hasMore == true`, o cliente continua a pedir com `since_revision = lastReturnedRevision`.
- Se o registo local tiver `is_dirty == 1`, **não** sobrescrever silenciosamente: criar/atualizar entrada em `sync_conflicts`.

---

## 4. Schema JSON Decifrado por Entidade

- **`streak`:** `{ sync_id, name, type, is_archived, order_index, remind_hour, remind_minute, tag, completed_dates_json, notify_days_json, history_json }`
- **`task`:** `{ sync_id, name, is_completed, completion_date, priority (1..5, 5=máxima, 3=normal), tag, order_index, notes, due_date, end_date, reminder_minutes_before, recurrence_id, is_archived, completion_note, subtasks?: [{ sync_id, name, is_completed, order_index }] }`
- **`list`:** `{ sync_id, name, content, tag, background_color, is_pinned, order_index, is_archived }`
- **`tag`:** `{ sync_id, name, color, type }`
- **`diary`:** `{ sync_id, date_iso, content, mood }`

---

## 5. Backups no Servidor

- `GET /backup/status` → devolve o estado dos **3 slots independentes** por utilizador (`backup_1.json` .. `backup_3.json`) e validação `sha256Valid`.
- `POST /backup/run` → força uma exportação e rotação imediata validada por SHA-256.
- `GET /backup/download/:slot` → descarrega o snapshot cifrado validado por SHA-256 do slot `1..3` para restauro nos clientes.

---

## 6. Checklist para Integração na App Android (`MyStreaks`)

1. Migração Room para adicionar `syncId`, `updatedAt`, `deletedAt`, `baseRevision`, `isDirty` às entidades + tabela `SyncConflict`.
2. Biblioteca Argon2id (`lambdaworks` / `argon2kt`) + `javax.crypto` (`AES/GCM/NoPadding`) + `AndroidKeyStore` para guardar a DEK.
3. Cliente `OkHttp`/`Retrofit` contra `http://<TAILSCALE_IP>:8443` usando `CredentialManager` (Google Sign-In) + `/auth/key-bundle` para obter a mesma DEK do Desktop.
4. `SyncWorker` (`WorkManager`) periódico + diálogo de resolução de conflitos com checkbox por alteração e checkbox geral.
