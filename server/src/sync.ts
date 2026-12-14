import { pool } from "./db.js";

const VALID_ENTITY_TYPES = new Set(["streak", "task", "list", "tag", "diary"]);
const MAX_CIPHERTEXT_B64_LEN = 1024 * 1024; // 1 MB per encrypted record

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

export function validateAndDeduplicatePushRecords(records: PushRecordInput[]): PushRecordInput[] {
  const dedup = new Map<string, PushRecordInput>();
  for (const rec of records) {
    if (!VALID_ENTITY_TYPES.has(rec.entityType)) {
      throw new Error(`entityType inválido: ${rec.entityType}`);
    }
    if (!rec.syncId || typeof rec.syncId !== "string" || rec.syncId.length > 128) {
      throw new Error("syncId inválido.");
    }
    if (!Number.isInteger(rec.baseRevision) || rec.baseRevision < 0) {
      throw new Error("baseRevision inválido.");
    }
    if (!Number.isSafeInteger(rec.updatedAt) || rec.updatedAt < 0) {
      throw new Error("updatedAt inválido.");
    }
    if (
      rec.deletedAt !== null &&
      rec.deletedAt !== undefined &&
      (!Number.isSafeInteger(rec.deletedAt) || rec.deletedAt < 0)
    ) {
      throw new Error("deletedAt inválido.");
    }
    if (
      !rec.ciphertextB64 ||
      typeof rec.ciphertextB64 !== "string" ||
      rec.ciphertextB64.length > MAX_CIPHERTEXT_B64_LEN
    ) {
      throw new Error("ciphertextB64 inválido ou excede 1 MB.");
    }
    dedup.set(`${rec.entityType}:${rec.syncId}`, {
      ...rec,
      deletedAt: rec.deletedAt ?? null,
    });
  }
  return Array.from(dedup.values());
}

export function shouldRejectPushAsConflict(
  existing: { revision: number; updatedAt: number } | undefined,
  rec: { baseRevision: number; updatedAt: number },
  _forceOverwriteOlder = false
): boolean {
  if (!existing) return false;
  // Causal revision check: if the server already has a newer revision than what the client
  // based its edit on, flag a conflict. Once the client is at >= existing.revision,
  // cross-device clock skew must not reject legitimate CRUD edits.
  return existing.revision > rec.baseRevision;
}

export async function pushRecords(
  userId: string,
  records: PushRecordInput[],
  deviceName?: string,
  forceOverwriteOlder = false
): Promise<{ applied: AppliedRecord[]; conflicts: ConflictRecord[]; latestRevision: number }> {
  const normalizedRecords = validateAndDeduplicatePushRecords(records);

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

    if (normalizedRecords.length > 0) {
      // Batch-fetch all existing rows for the incoming keys in one query (avoiding N+1)
      const entityTypes = normalizedRecords.map((r) => r.entityType);
      const syncIds = normalizedRecords.map((r) => r.syncId);
      const existingRes = await client.query<{
        entity_type: string;
        sync_id: string;
        revision: string;
        ciphertext_b64: string;
        updated_at: string;
        deleted_at: string | null;
      }>(
        `SELECT er.entity_type, er.sync_id, er.revision, er.ciphertext_b64, er.updated_at, er.deleted_at
         FROM encrypted_records er
         JOIN unnest($2::text[], $3::text[]) AS k(entity_type, sync_id)
           ON er.entity_type = k.entity_type AND er.sync_id = k.sync_id
         WHERE er.user_id = $1
         FOR UPDATE`,
        [userId, entityTypes, syncIds]
      );

      const existingMap = new Map<
        string,
        {
          revision: number;
          ciphertextB64: string;
          updatedAt: number;
          deletedAt: number | null;
        }
      >();
      for (const row of existingRes.rows) {
        existingMap.set(`${row.entity_type}:${row.sync_id}`, {
          revision: Number(row.revision),
          ciphertextB64: row.ciphertext_b64,
          updatedAt: Number(row.updated_at),
          deletedAt: row.deleted_at ? Number(row.deleted_at) : null,
        });
      }

      const toUpsert: Array<{
        entityType: string;
        syncId: string;
        revision: number;
        ciphertextB64: string;
        updatedAt: number;
        deletedAt: number | null;
      }> = [];

      for (const rec of normalizedRecords) {
        const key = `${rec.entityType}:${rec.syncId}`;
        const existing = existingMap.get(key);
        if (shouldRejectPushAsConflict(existing, rec, forceOverwriteOlder)) {
          conflicts.push({
            entityType: rec.entityType,
            syncId: rec.syncId,
            serverRevision: existing!.revision,
            remoteCiphertextB64: existing!.ciphertextB64,
            remoteUpdatedAt: existing!.updatedAt,
            remoteDeletedAt: existing!.deletedAt,
          });
          continue;
        }

        currentRev += 1;
        existingMap.set(key, {
          revision: currentRev,
          ciphertextB64: rec.ciphertextB64,
          updatedAt: rec.updatedAt,
          deletedAt: rec.deletedAt,
        });
        toUpsert.push({
          entityType: rec.entityType,
          syncId: rec.syncId,
          revision: currentRev,
          ciphertextB64: rec.ciphertextB64,
          updatedAt: rec.updatedAt,
          deletedAt: rec.deletedAt,
        });
        applied.push({
          entityType: rec.entityType,
          syncId: rec.syncId,
          newRevision: currentRev,
        });
      }

      if (toUpsert.length > 0) {
        const cleanDevice = deviceName?.trim() || null;
        await client.query(
          `INSERT INTO encrypted_records (user_id, entity_type, sync_id, revision, ciphertext_b64, updated_at, deleted_at, updated_by_device)
           SELECT $1, u.entity_type, u.sync_id, u.revision, u.ciphertext_b64, u.updated_at, u.deleted_at, $8
           FROM unnest($2::text[], $3::text[], $4::bigint[], $5::text[], $6::bigint[], $7::bigint[])
             AS u(entity_type, sync_id, revision, ciphertext_b64, updated_at, deleted_at)
           ON CONFLICT (user_id, entity_type, sync_id) DO UPDATE SET
             revision = EXCLUDED.revision,
             ciphertext_b64 = EXCLUDED.ciphertext_b64,
             updated_at = EXCLUDED.updated_at,
             deleted_at = EXCLUDED.deleted_at,
             updated_by_device = EXCLUDED.updated_by_device`,
          [
            userId,
            toUpsert.map((u) => u.entityType),
            toUpsert.map((u) => u.syncId),
            toUpsert.map((u) => u.revision),
            toUpsert.map((u) => u.ciphertextB64),
            toUpsert.map((u) => u.updatedAt),
            toUpsert.map((u) => u.deletedAt),
            cleanDevice,
          ]
        );
      }
    }

    if (records.length > 0 && applied.length > 0) {
      const nowMs = Date.now();
      const cleanDevice = deviceName?.trim() || null;
      await client.query(
        "UPDATE users SET next_revision = $1, last_sync_at = $2, last_sync_device = COALESCE($3, last_sync_device) WHERE id = $4",
        [currentRev, nowMs, cleanDevice, userId]
      );
    }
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
  sinceRevision: number,
  limit = 200
): Promise<{
  records: Array<{
    entityType: string;
    syncId: string;
    revision: number;
    ciphertextB64: string;
    updatedAt: number;
    deletedAt: number | null;
  }>;
  latestRevision: number;
  lastReturnedRevision: number;
  hasMore: boolean;
}> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const userRow = await client.query<{ next_revision: string }>(
      "SELECT next_revision FROM users WHERE id = $1",
      [userId]
    );
    const latestRevision = userRow.rows.length > 0 ? Number(userRow.rows[0].next_revision) : 0;

    const res = await client.query<{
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
       ORDER BY revision ASC
       LIMIT $3`,
      [userId, sinceRevision, safeLimit + 1]
    );
    await client.query("COMMIT");

    const hasMore = res.rows.length > safeLimit;
    const pageRows = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const lastReturnedRevision = hasMore
      ? Number(pageRows[pageRows.length - 1].revision)
      : latestRevision;

    return {
      latestRevision,
      lastReturnedRevision,
      hasMore,
      records: pageRows.map((r) => ({
        entityType: r.entity_type,
        syncId: r.sync_id,
        revision: Number(r.revision),
        ciphertextB64: r.ciphertext_b64,
        updatedAt: Number(r.updated_at),
        deletedAt: r.deleted_at ? Number(r.deleted_at) : null,
      })),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getSyncSummary(userId: string): Promise<{
  latestRevision: number;
  lastSyncAt: number | null;
  lastSyncDevice: string | null;
  totalRecords: number;
  activeRecords: number;
  deletedRecords: number;
  byType: Record<string, number>;
}> {
  const client = await pool.connect();
  let userRow;
  let countsRes;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    userRow = await client.query<{
      next_revision: string;
      last_sync_at: string | null;
      last_sync_device: string | null;
    }>("SELECT next_revision, last_sync_at, last_sync_device FROM users WHERE id = $1", [userId]);

    countsRes = await client.query<{
      entity_type: string;
      active_cnt: string;
      deleted_cnt: string;
      max_ua: string | null;
    }>(
      `SELECT entity_type,
              COUNT(*) FILTER (WHERE deleted_at IS NULL) AS active_cnt,
              COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted_cnt,
              MAX(updated_at) AS max_ua
       FROM encrypted_records
       WHERE user_id = $1
       GROUP BY entity_type`,
      [userId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const byType: Record<string, number> = {
    streak: 0,
    task: 0,
    list: 0,
    tag: 0,
    diary: 0,
  };
  let activeRecords = 0;
  let deletedRecords = 0;
  let fallbackMaxUa = 0;

  for (const r of countsRes.rows) {
    const act = Number(r.active_cnt || 0);
    const del = Number(r.deleted_cnt || 0);
    byType[r.entity_type] = act;
    activeRecords += act;
    deletedRecords += del;
    if (r.max_ua) {
      fallbackMaxUa = Math.max(fallbackMaxUa, Number(r.max_ua));
    }
  }

  const u = userRow.rows[0];
  const lastSyncAt = u?.last_sync_at
    ? Number(u.last_sync_at)
    : fallbackMaxUa > 0
      ? fallbackMaxUa
      : null;

  return {
    latestRevision: u ? Number(u.next_revision) : 0,
    lastSyncAt,
    lastSyncDevice: u?.last_sync_device || null,
    totalRecords: activeRecords + deletedRecords,
    activeRecords,
    deletedRecords,
    byType,
  };
}

export async function cleanupOldTombstones(retentionDays = 90): Promise<number> {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let totalDeleted = 0;
  while (true) {
    const res = await pool.query(
      `DELETE FROM encrypted_records
       WHERE ctid IN (
         SELECT ctid FROM encrypted_records
         WHERE deleted_at IS NOT NULL AND deleted_at < $1
         LIMIT 5000
       )`,
      [cutoff]
    );
    const count = res.rowCount ?? 0;
    totalDeleted += count;
    if (count < 5000) break;
  }
  return totalDeleted;
}
