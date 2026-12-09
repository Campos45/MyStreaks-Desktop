import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyRequest } from "fastify";
import {
  type AuthPayload,
  requireAuth,
  rotateRefreshToken,
  verifyGoogleAndIssueTokens,
} from "./auth.js";
import { getUserBackupStatus, runBackupForAllUsers, runBackupForUser } from "./backup.js";
import { initDatabase, pool } from "./db.js";
import { pullRecords, pushRecords, type PushRecordInput } from "./sync.js";

type AuthedRequest = FastifyRequest & { user: AuthPayload };

const app = Fastify({
  logger: true,
  bodyLimit: 10 * 1024 * 1024, // 10 MB max per sync batch
});

await app.register(cors, { origin: true });
await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });

app.get("/health", async () => ({ status: "ok", e2ee: true }));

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

app.post<{ Body: { records: PushRecordInput[] } }>(
  "/sync/push",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    const records = request.body?.records;
    if (!Array.isArray(records)) {
      return reply.code(400).send({ error: "records deve ser um array." });
    }
    return await pushRecords(user.sub, records);
  }
);

app.get<{ Querystring: { since_revision?: string } }>(
  "/sync/pull",
  { preHandler: requireAuth },
  async (request) => {
    const user = (request as AuthedRequest).user;
    const since = Number(request.query?.since_revision || 0);
    return await pullRecords(user.sub, Number.isFinite(since) ? since : 0);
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

app.put<{ Body: Record<string, unknown> }>(
  "/auth/key-bundle",
  { preHandler: requireAuth },
  async (request, reply) => {
    const user = (request as AuthedRequest).user;
    if (!request.body || typeof request.body !== "object") {
      return reply.code(400).send({ error: "Key-bundle inválido." });
    }
    await pool.query("UPDATE users SET key_bundle_json = $1 WHERE id = $2", [
      JSON.stringify(request.body),
      user.sub,
    ]);
    return { ok: true };
  }
);

async function start() {
  await initDatabase();

  const hours = Number(process.env.BACKUP_INTERVAL_HOURS || 6);
  const intervalMs = Math.max(1, hours) * 60 * 60 * 1000;
  setInterval(() => {
    runBackupForAllUsers().catch((err) => console.error("[backup] scheduler error:", err));
  }, intervalMs);

  const port = Number(process.env.PORT || 8443);
  await app.listen({ port, host: "0.0.0.0" });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
