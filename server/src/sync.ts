import { pool } from "./db.js";

export interface PushRecordInput {
  entityType: string;
  syncId: string;
  baseRevision: number;
  ciphertextB64: string;
  updatedAt: number;
  deletedAt: number | null;
}

export interface AppliedRecord {
  entityType: string;
  syncId: string;
  newRevision: number;
}

export interface ConflictRecord {
  entityType: string;
  syncId: string;
  serverRevision: number;
  remoteCiphertextB64: string;
  remoteUpdatedAt: number;
  remoteDeletedAt: number | null;
}

export async function pushRecords(
  userId: string,
  records: PushRecordInput[]
): Promise<{ applied: AppliedRecord[]; conflicts: ConflictRecord[]; latestRevision: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const userRow = await client.query<{ next_revision: string }>(
      "SELECT next_revision FROM users WHERE id = $1 FOR UPDATE",
      [userId]
    );
    if (userRow.rows.length === 0) {
      throw new Error("Utilizador não encontrado.");
    }

    let currentRev = Number(userRow.rows[0].next_revision);
    const applied: AppliedRecord[] = [];
    const conflicts: ConflictRecord[] = [];

    for (const rec of records) {
      const existing = await client.query<{
        revision: string;
        ciphertext_b64: string;
        updated_at: string;
        deleted_at: string | null;
      }>(
        `SELECT revision, ciphertext_b64, updated_at, deleted_at
         FROM encrypted_records
         WHERE user_id = $1 AND entity_type = $2 AND sync_id = $3
         FOR UPDATE`,
        [userId, rec.entityType, rec.syncId]
      );

      if (existing.rows.length > 0) {
        const serverRev = Number(existing.rows[0].revision);
        if (serverRev > rec.baseRevision) {
          conflicts.push({
            entityType: rec.entityType,
            syncId: rec.syncId,
            serverRevision: serverRev,
            remoteCiphertextB64: existing.rows[0].ciphertext_b64,
            remoteUpdatedAt: Number(existing.rows[0].updated_at),
            remoteDeletedAt: existing.rows[0].deleted_at
              ? Number(existing.rows[0].deleted_at)
              : null,
          });
          continue;
        }
      }

      currentRev += 1;
      await client.query(
        `INSERT INTO encrypted_records (user_id, entity_type, sync_id, revision, ciphertext_b64, updated_at, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, entity_type, sync_id) DO UPDATE SET
           revision = EXCLUDED.revision,
           ciphertext_b64 = EXCLUDED.ciphertext_b64,
           updated_at = EXCLUDED.updated_at,
           deleted_at = EXCLUDED.deleted_at`,
        [
          userId,
          rec.entityType,
          rec.syncId,
          currentRev,
          rec.ciphertextB64,
          rec.updatedAt,
          rec.deletedAt,
        ]
      );

      applied.push({
        entityType: rec.entityType,
        syncId: rec.syncId,
        newRevision: currentRev,
      });
    }

    await client.query("UPDATE users SET next_revision = $1 WHERE id = $2", [
      currentRev,
      userId,
    ]);
    await client.query("COMMIT");

    return { applied, conflicts, latestRevision: currentRev };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function pullRecords(
  userId: string,
  sinceRevision: number
): Promise<{ records: Array<{
  entityType: string;
  syncId: string;
  revision: number;
  ciphertextB64: string;
  updatedAt: number;
  deletedAt: number | null;
}>; latestRevision: number }> {
  const userRow = await pool.query<{ next_revision: string }>(
    "SELECT next_revision FROM users WHERE id = $1",
    [userId]
  );
  const latestRevision = userRow.rows.length > 0 ? Number(userRow.rows[0].next_revision) : 0;

  const res = await pool.query<{
    entity_type: string;
    sync_id: string;
    revision: string;
    ciphertext_b64: string;
    updated_at: string;
    deleted_at: string | null;
  }>(
    `SELECT entity_type, sync_id, revision, ciphertext_b64, updated_at, deleted_at
     FROM encrypted_records
     WHERE user_id = $1 AND revision > $2
     ORDER BY revision ASC`,
    [userId, sinceRevision]
  );

  return {
    latestRevision,
    records: res.rows.map((r) => ({
      entityType: r.entity_type,
      syncId: r.sync_id,
      revision: Number(r.revision),
      ciphertextB64: r.ciphertext_b64,
      updatedAt: Number(r.updated_at),
      deletedAt: r.deleted_at ? Number(r.deleted_at) : null,
    })),
  };
}
