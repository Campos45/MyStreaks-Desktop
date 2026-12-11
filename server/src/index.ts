import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyRequest } from "fastify";
import {
  type AuthPayload,
  cleanupExpiredTokens,
  exchangeGoogleCodeAndIssueTokens,
  getPublicAuthConfig,
  listUserDevices,
  loginLocalUser,
  registerLocalUser,
  requireAuth,
  revokeRefreshTokenByValue,
  revokeUserDevice,
  rotateRefreshToken,
  verifyGoogleAndIssueTokens,
} from "./auth.js";
import {
  getBackupSlotContent,
  getUserBackupStatus,
  runBackupForAllUsers,
  runBackupForUser,
} from "./backup.js";
import { initDatabase, pool } from "./db.js";
import { notifyUserSyncUpdated, subscribeUserSyncEvents } from "./events.js";
import {
  cleanupOldTombstones,
  getSyncSummary,
  pullRecords,
  pushRecords,
  type PushRecordInput,
} from "./sync.js";

type AuthedRequest = FastifyRequest & { user: AuthPayload };

const app = Fastify({
  logger: true,
  bodyLimit: 10 * 1024 * 1024, // 10 MB max per sync batch
});

const allowedCorsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

await app.register(cors, {
  origin: allowedCorsOrigins.length > 0 ? allowedCorsOrigins : false,
});
await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });

app.get("/health", async () => ({ status: "ok", e2ee: true }));

app.get("/auth/config", async () => getPublicAuthConfig());

app.post<{
  Body: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientId?: string;
    deviceName?: string;
  };
}>("/auth/google-code", async (request, reply) => {
  const { code, codeVerifier, redirectUri, clientId, deviceName } = request.body || {};
  if (!code || !codeVerifier || !redirectUri) {
    return reply.code(400).send({ error: "code, codeVerifier e redirectUri obrigatórios." });
  }
  try {
    return await exchangeGoogleCodeAndIssueTokens(
      code,
      codeVerifier,
      redirectUri,
      deviceName || "Desktop",
      clientId
    );
  } catch (err) {
    return reply.code(401).send({ error: (err as Error).message });
  }
});

app.post<{ Body: { username: string; password: string; deviceName?: string } }>(
  "/auth/register",
  async (request, reply) => {
    const { username, password, deviceName } = request.body || {};
    if (!username || !password) {
      return reply.code(400).send({ error: "username e password obrigatórios." });
    }
    try {
      return await registerLocalUser(username, password, deviceName || "Desktop");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  }
);

app.post<{ Body: { username: string; password: string; deviceName?: string } }>(
  "/auth/login",
  async (request, reply) => {
    const { username, password, deviceName } = request.body || {};
    if (!username || !password) {
      return reply.code(400).send({ error: "username e password obrigatórios." });
    }
    try {
      return await loginLocalUser(username, password, deviceName || "Desktop");
    } catch (err) {
      return reply.code(401).send({ error: (err as Error).message });
    }
  }
);

app.post<{ Body: { idToken: string; deviceName?: string } }>(
  "/auth/google",
  async (request, reply) => {
    const { idToken, deviceName } = request.body || {};
    if (!idToken) {
      return reply.code(400).send({ error: "idToken obrigatório." });
    }
    try {
      return await verifyGoogleAndIssueTokens(idToken, deviceName || "Desktop");
    } catch (err) {
      return reply.code(401).send({ error: (err as Error).message });
    }
  }
);

app.post<{ Body: { refreshToken: string } }>(
  "/auth/refresh",
  async (request, reply) => {
    const { refreshToken } = request.body || {};
    if (!refreshToken) {
      return reply.code(400).send({ error: "refreshToken obrigatório." });
    }
    try {
      return await rotateRefreshToken(refreshToken);
    } catch (err) {
      return reply.code(401).send({ error: (err as Error).message });
    }
  }
);

app.post<{ Body: { refreshToken?: string } }>(
  "/auth/logout",
  async (request, reply) => {
    const refreshToken = request.body?.refreshToken?.trim();
    if (!refreshToken) {
      return reply.code(400).send({ error: "refreshToken obrigatório." });
    }
    await revokeRefreshTokenByValue(refreshToken);
    return { ok: true };
  }
);

app.get("/auth/devices", { preHandler: requireAuth }, async (request) => {
  const user = (request as AuthedRequest).user;
  const devices = await listUserDevices(user.sub);
  return { devices };
});

app.delete<{ Params: { id: string } }>(
  "/auth/devices/:id",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    const removed = await revokeUserDevice(user.sub, request.params.id);
    if (!removed) {
      return reply.code(404).send({ error: "Dispositivo não encontrado." });
    }
    return { ok: true };
  }
);

app.post<{
  Body: { records: PushRecordInput[]; deviceName?: string; forceOverwriteOlder?: boolean };
}>(
  "/sync/push",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    const records = request.body?.records;
    if (!Array.isArray(records)) {
      return reply.code(400).send({ error: "records deve ser um array." });
    }
    try {
      const device = request.body?.deviceName || user.deviceName;
      const forceOlder = Boolean(request.body?.forceOverwriteOlder);
      const res = await pushRecords(user.sub, records, device, forceOlder);
      if (res.applied.length > 0) {
        notifyUserSyncUpdated(user.sub, res.latestRevision, device);
      }
      return res;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  }
);

app.get("/sync/events", { preHandler: requireAuth }, async (request, reply) => {
  const user = (request as AuthedRequest).user;
  reply.hijack();
  const cleanup = subscribeUserSyncEvents(user.sub, reply.raw);
  request.raw.on("close", cleanup);
});

app.get("/sync/summary", { preHandler: requireAuth }, async (request) => {
  const user = (request as AuthedRequest).user;
  return await getSyncSummary(user.sub);
});

app.get<{ Querystring: { since_revision?: string; limit?: string } }>(
  "/sync/pull",
  { preHandler: requireAuth },
  async (request) => {
    const user = (request as AuthedRequest).user;
    const since = Number(request.query?.since_revision || 0);
    const limit = Number(request.query?.limit || 200);
    return await pullRecords(
      user.sub,
      Number.isFinite(since) ? since : 0,
      Number.isFinite(limit) ? limit : 200
    );
  }
);

app.get("/backup/status", { preHandler: requireAuth }, async (request) => {
  const user = (request as AuthedRequest).user;
  const slots = await getUserBackupStatus(user.sub);
  return { slots };
});

app.post("/backup/run", { preHandler: requireAuth }, async (request) => {
  const user = (request as AuthedRequest).user;
  return await runBackupForUser(user.sub);
});

app.get<{ Params: { slot: string } }>(
  "/backup/download/:slot",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    const slotNum = Number(request.params.slot);
    try {
      return await getBackupSlotContent(user.sub, slotNum);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  }
);

app.get("/auth/key-bundle", { preHandler: requireAuth }, async (request, reply) => {
  const user = (request as AuthedRequest).user;
  const res = await pool.query<{ key_bundle_json: string | null }>(
    "SELECT key_bundle_json FROM users WHERE id = $1",
    [user.sub]
  );
  const bundle = res.rows[0]?.key_bundle_json;
  if (!bundle) {
    return reply.code(404).send({ error: "Nenhum key-bundle encontrado no servidor." });
  }
  return JSON.parse(bundle);
});

app.put<{ Body: Record<string, unknown>; Querystring: { overwrite?: string } }>(
  "/auth/key-bundle",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    if (!request.body || typeof request.body !== "object") {
      return reply.code(400).send({ error: "Key-bundle inválido." });
    }
    const overwrite = request.query?.overwrite !== "false";
    const now = Date.now();
    if (!overwrite) {
      const res = await pool.query<{ key_bundle_json: string | null }>(
        "SELECT key_bundle_json FROM users WHERE id = $1",
        [user.sub]
      );
      if (res.rows[0]?.key_bundle_json) {
        return reply.code(409).send({ error: "Já existe um key-bundle no servidor." });
      }
    }
    await pool.query(
      "UPDATE users SET key_bundle_json = $1, key_bundle_updated_at = $2 WHERE id = $3",
      [JSON.stringify(request.body), now, user.sub]
    );
    return { ok: true, updatedAt: now };
  }
);

async function start() {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET é obrigatório.");
  }
  if (!process.env.GOOGLE_CLIENT_ID) {
    throw new Error("GOOGLE_CLIENT_ID é obrigatório.");
  }
  if (!process.env.GOOGLE_CLIENT_SECRET) {
    console.warn(
      "[auth] AVISO: GOOGLE_CLIENT_SECRET não definido — /auth/google-code no Desktop poderá falhar se o OAuth Client exigir secret."
    );
  }

  await initDatabase();

  const hours = Number(process.env.BACKUP_INTERVAL_HOURS || 6);
  const intervalMs = Math.max(1, hours) * 60 * 60 * 1000;
  setInterval(() => {
    runBackupForAllUsers().catch((err) => console.error("[backup] scheduler error:", err));
    cleanupExpiredTokens().catch((err) => console.error("[auth] token cleanup error:", err));
    cleanupOldTombstones(90).catch((err) => console.error("[sync] tombstone cleanup error:", err));
  }, intervalMs);

  const port = Number(process.env.PORT || 8443);
  await app.listen({ port, host: "0.0.0.0" });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
