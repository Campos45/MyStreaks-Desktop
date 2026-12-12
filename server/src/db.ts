import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

pool.on("error", (err) => {
  console.error("[db] unexpected idle PostgreSQL client error:", err);
});

export async function initDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(88421001)");
    await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      google_sub TEXT UNIQUE,
      email TEXT UNIQUE,
      username TEXT UNIQUE,
      password_hash TEXT,
      auth_type TEXT NOT NULL DEFAULT 'google',
      next_revision BIGINT NOT NULL DEFAULT 0,
      key_bundle_json TEXT,
      key_bundle_updated_at BIGINT,
      last_sync_at BIGINT,
      last_sync_device TEXT,
      created_at BIGINT NOT NULL
    );

    ALTER TABLE users ALTER COLUMN google_sub DROP NOT NULL;
    ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT UNIQUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_type TEXT NOT NULL DEFAULT 'google';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS key_bundle_json TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS key_bundle_updated_at BIGINT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_sync_at BIGINT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_sync_device TEXT;

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_name TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      revoked_at BIGINT,
      created_at BIGINT NOT NULL
    );

    ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS revoked_at BIGINT;
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens (token_hash);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens (user_id);

    CREATE TABLE IF NOT EXISTS encrypted_records (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      sync_id TEXT NOT NULL,
      revision BIGINT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      updated_at BIGINT NOT NULL,
      deleted_at BIGINT,
      updated_by_device TEXT,
      PRIMARY KEY (user_id, entity_type, sync_id)
    );

    ALTER TABLE encrypted_records ADD COLUMN IF NOT EXISTS updated_by_device TEXT;

    CREATE INDEX IF NOT EXISTS idx_encrypted_records_rev
      ON encrypted_records (user_id, revision);
    CREATE INDEX IF NOT EXISTS idx_encrypted_records_deleted
      ON encrypted_records (deleted_at) WHERE deleted_at IS NOT NULL;
  `);
  } finally {
    await client.query("SELECT pg_advisory_unlock(88421001)").catch(() => {});
    client.release();
  }
}
