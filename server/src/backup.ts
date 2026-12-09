import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pool } from "./db.js";

export interface BackupSlotInfo {
  slot: number;
  exists: boolean;
  sizeBytes: number;
  sha256Valid: boolean;
  modifiedAt: string | null;
}

function getBackupBaseDir(): string {
  return process.env.BACKUP_DIR || path.resolve("backups");
}

function sha256Hex(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function runBackupForUser(userId: string): Promise<{ sha256: string; recordCount: number }> {
  const userRes = await pool.query<{ id: string; email: string; next_revision: string }>(
    "SELECT id, email, next_revision FROM users WHERE id = $1",
    [userId]
  );
  if (userRes.rows.length === 0) {
    throw new Error("Utilizador não encontrado.");
  }

  const recordsRes = await pool.query<{
    entity_type: string;
    sync_id: string;
    revision: string;
    ciphertext_b64: string;
    updated_at: string;
    deleted_at: string | null;
  }>(
    `SELECT entity_type, sync_id, revision, ciphertext_b64, updated_at, deleted_at
     FROM encrypted_records
     WHERE user_id = $1
     ORDER BY revision ASC`,
    [userId]
  );

  const normalizedRecords = recordsRes.rows.map((r) => ({
    entity_type: r.entity_type,
    sync_id: r.sync_id,
    revision: Number(r.revision),
    ciphertext_b64: r.ciphertext_b64,
    updated_at: Number(r.updated_at),
    deleted_at: r.deleted_at !== null ? Number(r.deleted_at) : null,
  }));

  const snapshot = {
    version: 1,
    exportedAt: new Date().toISOString(),
    userId,
    nextRevision: Number(userRes.rows[0].next_revision),
    records: normalizedRecords,
  };

  const json = JSON.stringify(snapshot, null, 2);
  const expectedHash = sha256Hex(json);

  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  await fs.mkdir(userDir, { recursive: true });

  const tmpData = path.join(userDir, "backup_tmp.json");
  const tmpHash = path.join(userDir, "backup_tmp.json.sha256");

  await fs.writeFile(tmpData, json, "utf8");
  await fs.writeFile(tmpHash, `${expectedHash}\n`, "utf8");

  // Verify temp write integrity before rotating existing backups
  const readBack = await fs.readFile(tmpData, "utf8");
  if (sha256Hex(readBack) !== expectedHash) {
    throw new Error("Falha na verificação SHA-256 do backup temporário; rotação abortada.");
  }
  JSON.parse(readBack);

  // Rotate: 2 -> 3, 1 -> 2, tmp -> 1
  const slotPath = (n: number) => path.join(userDir, `backup_${n}.json`);
  const hashPath = (n: number) => path.join(userDir, `backup_${n}.json.sha256`);

  if (await fileExists(slotPath(2))) {
    await fs.rename(slotPath(2), slotPath(3));
    if (await fileExists(hashPath(2))) await fs.rename(hashPath(2), hashPath(3));
  }
  if (await fileExists(slotPath(1))) {
    await fs.rename(slotPath(1), slotPath(2));
    if (await fileExists(hashPath(1))) await fs.rename(hashPath(1), hashPath(2));
  }
  await fs.rename(tmpData, slotPath(1));
  await fs.rename(tmpHash, hashPath(1));

  return { sha256: expectedHash, recordCount: recordsRes.rows.length };
}

export async function runBackupForAllUsers(): Promise<void> {
  const users = await pool.query<{ id: string }>("SELECT id FROM users");
  for (const row of users.rows) {
    try {
      await runBackupForUser(row.id);
    } catch (err) {
      console.error(`[backup] Erro no backup do utilizador ${row.id}:`, err);
    }
  }
}

export async function getUserBackupStatus(userId: string): Promise<BackupSlotInfo[]> {
  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  const slots: BackupSlotInfo[] = [];

  for (const slot of [1, 2, 3]) {
    const dataFile = path.join(userDir, `backup_${slot}.json`);
    const hashFile = path.join(userDir, `backup_${slot}.json.sha256`);

    if (!(await fileExists(dataFile))) {
      slots.push({ slot, exists: false, sizeBytes: 0, sha256Valid: false, modifiedAt: null });
      continue;
    }

    const stat = await fs.stat(dataFile);
    const content = await fs.readFile(dataFile, "utf8");
    let sha256Valid = false;
    if (await fileExists(hashFile)) {
      const storedHash = (await fs.readFile(hashFile, "utf8")).trim();
      sha256Valid = sha256Hex(content) === storedHash;
    }

    slots.push({
      slot,
      exists: true,
      sizeBytes: stat.size,
      sha256Valid,
      modifiedAt: stat.mtime.toISOString(),
    });
  }

  return slots;
}

export async function getBackupSlotContent(
  userId: string,
  slot: number
): Promise<{ slot: number; sha256: string; snapshot: unknown }> {
  if (![1, 2, 3].includes(slot)) {
    throw new Error("Slot de backup inválido (esperado 1, 2 ou 3).");
  }
  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  const dataFile = path.join(userDir, `backup_${slot}.json`);
  const hashFile = path.join(userDir, `backup_${slot}.json.sha256`);

  if (!(await fileExists(dataFile))) {
    throw new Error(`Backup slot #${slot} não encontrado.`);
  }
  const content = await fs.readFile(dataFile, "utf8");
  const actualHash = sha256Hex(content);
  if (await fileExists(hashFile)) {
    const storedHash = (await fs.readFile(hashFile, "utf8")).trim();
    if (actualHash !== storedHash) {
      throw new Error(`Checksum SHA-256 inválido no slot #${slot}.`);
    }
  }
  return {
    slot,
    sha256: actualHash,
    snapshot: JSON.parse(content),
  };
}
