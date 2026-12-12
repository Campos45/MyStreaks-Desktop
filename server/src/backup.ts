import crypto from "node:crypto";
import fsSync from "node:fs";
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

function sha256BufferHex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256FileStreamHex(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fsSync.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

const activeUserBackups = new Map<string, Promise<{ sha256: string; recordCount: number }>>();

export class BackupError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export function runBackupForUser(userId: string): Promise<{ sha256: string; recordCount: number }> {
  const running = activeUserBackups.get(userId);
  if (running) return running;
  const p = runBackupForUserInner(userId).finally(() => {
    activeUserBackups.delete(userId);
  });
  activeUserBackups.set(userId, p);
  return p;
}

async function runBackupForUserInner(userId: string): Promise<{ sha256: string; recordCount: number }> {
  const client = await pool.connect();
  let userRow;
  let recordsRes;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const userRes = await client.query<{
      id: string;
      email: string | null;
      username: string | null;
      auth_type: string;
      key_bundle_json: string | null;
      next_revision: string;
    }>(
      "SELECT id, email, username, auth_type, key_bundle_json, next_revision FROM users WHERE id = $1",
      [userId]
    );
    if (userRes.rows.length === 0) {
      throw new BackupError(404, "Utilizador não encontrado.");
    }
    userRow = userRes.rows[0];

    recordsRes = await client.query<{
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
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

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
    authType: userRow.auth_type,
    username: userRow.username,
    keyBundleJson: userRow.key_bundle_json,
    nextRevision: Number(userRow.next_revision),
    records: normalizedRecords,
  };

  const jsonBuf = Buffer.from(JSON.stringify(snapshot), "utf8");
  const expectedHash = sha256BufferHex(jsonBuf);

  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  await fs.mkdir(userDir, { recursive: true });

  const tmpSuffix = crypto.randomUUID();
  const tmpData = path.join(userDir, `backup_tmp_${tmpSuffix}.json`);
  const tmpHash = path.join(userDir, `backup_tmp_${tmpSuffix}.json.sha256`);

  const fh = await fs.open(tmpData, "w");
  try {
    await fh.writeFile(jsonBuf);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.writeFile(tmpHash, `${expectedHash}\n`, "utf8");

  // Verify temp write integrity via streaming hash (avoids duplicating JSON in V8 heap)
  if ((await sha256FileStreamHex(tmpData)) !== expectedHash) {
    await fs.rm(tmpData, { force: true }).catch(() => {});
    await fs.rm(tmpHash, { force: true }).catch(() => {});
    throw new BackupError(500, "Falha na verificação SHA-256 do backup temporário; rotação abortada.");
  }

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
    let sha256Valid = false;
    if (await fileExists(hashFile)) {
      const [actualHash, storedHash] = await Promise.all([
        sha256FileStreamHex(dataFile),
        fs.readFile(hashFile, "utf8").then((s) => s.trim()),
      ]);
      sha256Valid = actualHash === storedHash;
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
    throw new BackupError(400, "Slot de backup inválido (esperado 1, 2 ou 3).");
  }
  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  const dataFile = path.join(userDir, `backup_${slot}.json`);
  const hashFile = path.join(userDir, `backup_${slot}.json.sha256`);

  if (!(await fileExists(dataFile))) {
    throw new BackupError(404, `Backup slot #${slot} não encontrado.`);
  }
  if (!(await fileExists(hashFile))) {
    throw new BackupError(422, `Ficheiro de checksum SHA-256 em falta no slot #${slot}.`);
  }
  const [contentBuf, storedHash] = await Promise.all([
    fs.readFile(dataFile),
    fs.readFile(hashFile, "utf8").then((s) => s.trim()),
  ]);
  const actualHash = sha256BufferHex(contentBuf);
  if (actualHash !== storedHash) {
    throw new BackupError(422, `Checksum SHA-256 inválido no slot #${slot}.`);
  }
  return {
    slot,
    sha256: actualHash,
    snapshot: JSON.parse(contentBuf.toString("utf8")),
  };
}

export async function deleteUserBackups(userId: string): Promise<void> {
  const userDir = path.join(getBackupBaseDir(), `user_${userId}`);
  await fs.rm(userDir, { recursive: true, force: true });
}
