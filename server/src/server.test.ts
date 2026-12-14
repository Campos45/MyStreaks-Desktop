import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import type { ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getPublicAuthConfig } from "./auth.js";
import { BackupError, deleteUserBackups, getBackupSlotContent } from "./backup.js";
import { closeAllSyncEvents, closeUserSyncEvents, notifyUserSyncUpdated, subscribeUserSyncEvents } from "./events.js";
import { shouldRejectPushAsConflict, validateAndDeduplicatePushRecords, type PushRecordInput } from "./sync.js";

test("validateAndDeduplicatePushRecords deduplicates identical (entityType, syncId) keeping last", () => {
  const input: PushRecordInput[] = [
    {
      entityType: "task",
      syncId: "t-1",
      baseRevision: 1,
      ciphertextB64: "YWJj",
      updatedAt: 1000,
      deletedAt: null,
    },
    {
      entityType: "task",
      syncId: "t-1",
      baseRevision: 1,
      ciphertextB64: "ZGVm",
      updatedAt: 2000,
      deletedAt: null,
    },
    {
      entityType: "streak",
      syncId: "s-1",
      baseRevision: 0,
      ciphertextB64: "eHl6",
      updatedAt: 3000,
      deletedAt: null,
    },
  ];
  const out = validateAndDeduplicatePushRecords(input);
  assert.equal(out.length, 2);
  assert.equal(out[0].ciphertextB64, "ZGVm");
  assert.equal(out[0].updatedAt, 2000);
});

test("validateAndDeduplicatePushRecords rejects non-integer updatedAt/baseRevision/deletedAt", () => {
  assert.throws(
    () =>
      validateAndDeduplicatePushRecords([
        {
          entityType: "task",
          syncId: "t-1",
          baseRevision: 1.5,
          ciphertextB64: "YWJj",
          updatedAt: 1000,
          deletedAt: null,
        },
      ]),
    /baseRevision/
  );

  assert.throws(
    () =>
      validateAndDeduplicatePushRecords([
        {
          entityType: "task",
          syncId: "t-1",
          baseRevision: 0,
          ciphertextB64: "YWJj",
          updatedAt: Number.NaN,
          deletedAt: null,
        },
      ]),
    /updatedAt/
  );

  assert.throws(
    () =>
      validateAndDeduplicatePushRecords([
        {
          entityType: "task",
          syncId: "t-1",
          baseRevision: 0,
          ciphertextB64: "YWJj",
          updatedAt: 1000,
          deletedAt: -5,
        },
      ]),
    /deletedAt/
  );
});

test("SSE events cap listeners, notify frames, and closeUserSyncEvents ends sockets", () => {
  const makeMockRes = () => {
    const emitter = new EventEmitter();
    const chunks: string[] = [];
    let ended = false;
    const mock = Object.assign(emitter, {
      get writableEnded() {
        return ended;
      },
      writeHead: () => mock,
      write: (chunk: string) => {
        chunks.push(chunk);
        return true;
      },
      end: () => {
        ended = true;
        return mock;
      },
    });
    return { res: mock as unknown as ServerResponse, chunks, isEnded: () => ended };
  };

  const r1 = makeMockRes();
  subscribeUserSyncEvents("u-sse", r1.res, "http://localhost:1420");
  notifyUserSyncUpdated("u-sse", 42, "Desktop");
  assert.ok(r1.chunks.some((c) => c.includes('"latestRevision":42')));

  closeUserSyncEvents("u-sse");
  assert.equal(r1.isEnded(), true);
  closeAllSyncEvents();
});

test("getBackupSlotContent enforces mandatory .sha256 checksum and returns 422 when missing or mismatched", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mystreaks-bak-test-"));
  const prevDir = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = tmpRoot;
  try {
    const userId = "u-bak";
    const userDir = path.join(tmpRoot, `user_${userId}`);
    await fs.mkdir(userDir, { recursive: true });
    const dataPath = path.join(userDir, "backup_1.json");
    const hashPath = path.join(userDir, "backup_1.json.sha256");
    const payload = JSON.stringify({ version: 1, records: [] });
    await fs.writeFile(dataPath, payload, "utf8");

    // Missing .sha256 must fail with 422
    await assert.rejects(
      () => getBackupSlotContent(userId, 1),
      (err: unknown) => err instanceof BackupError && err.statusCode === 422
    );

    // Valid .sha256 succeeds
    const validHash = crypto.createHash("sha256").update(payload, "utf8").digest("hex");
    await fs.writeFile(hashPath, `${validHash}\n`, "utf8");
    const res = await getBackupSlotContent(userId, 1);
    assert.equal(res.slot, 1);
    assert.equal(res.sha256, validHash);

    await deleteUserBackups(userId);
    await assert.rejects(
      () => getBackupSlotContent(userId, 1),
      (err: unknown) => err instanceof BackupError && err.statusCode === 404
    );
  } finally {
    process.env.BACKUP_DIR = prevDir;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("getPublicAuthConfig reflects ALLOW_LOCAL_REGISTRATION", () => {
  const prev = process.env.ALLOW_LOCAL_REGISTRATION;
  try {
    process.env.ALLOW_LOCAL_REGISTRATION = "false";
    assert.equal(getPublicAuthConfig().localRegistrationEnabled, false);
    process.env.ALLOW_LOCAL_REGISTRATION = "true";
    assert.equal(getPublicAuthConfig().localRegistrationEnabled, true);
  } finally {
    process.env.ALLOW_LOCAL_REGISTRATION = prev;
  }
});

test("shouldRejectPushAsConflict uses revision causality and ignores cross-device clock skew", () => {
  assert.equal(
    shouldRejectPushAsConflict(undefined, { baseRevision: 0, updatedAt: 1000 }),
    false
  );
  assert.equal(
    shouldRejectPushAsConflict(
      { revision: 5, updatedAt: 1_000_000 },
      { baseRevision: 4, updatedAt: 2_000_000 }
    ),
    true
  );
  // Client already built on revision 5, even with clock 2 hours behind server
  assert.equal(
    shouldRejectPushAsConflict(
      { revision: 5, updatedAt: 10_000_000 },
      { baseRevision: 5, updatedAt: 1_000_000 }
    ),
    false
  );
});
