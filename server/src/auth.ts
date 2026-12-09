import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { OAuth2Client } from "google-auth-library";
import jwt from "jsonwebtoken";
import { pool } from "./db.js";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET not configured");
  return secret;
}

function getAllowedEmails(): Set<string> {
  const raw = process.env.ALLOWED_EMAILS || "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export interface AuthPayload {
  sub: string;
  email: string;
}

export async function verifyGoogleAndIssueTokens(
  idToken: string,
  deviceName: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const ticket = await googleClient.verifyIdToken({
    idToken,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email || !payload.email_verified) {
    throw new Error("Google token inválido ou email não verificado.");
  }

  const email = payload.email.toLowerCase();
  const allowed = getAllowedEmails();
  if (!allowed.has(email)) {
    throw new Error("Conta Google não autorizada na allowlist deste servidor.");
  }

  const now = Date.now();
  const existing = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE google_sub = $1",
    [payload.sub]
  );

  let userId: string;
  if (existing.rows.length > 0) {
    userId = existing.rows[0].id;
  } else {
    userId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO users (id, google_sub, email, created_at) VALUES ($1, $2, $3, $4)",
      [userId, payload.sub, email, now]
    );
  }

  const accessToken = jwt.sign({ sub: userId, email } satisfies AuthPayload, getJwtSecret(), {
    expiresIn: "15m",
  });

  const refreshToken = crypto.randomBytes(48).toString("hex");
  const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
  await pool.query(
    "INSERT INTO refresh_tokens (id, user_id, device_name, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [crypto.randomUUID(), userId, device_nameOrDefault(deviceName), hashToken(refreshToken), expiresAt, now]
  );

  return { accessToken, refreshToken, userId, email };
}

function device_nameOrDefault(name: string): string {
  return name?.trim() || "Unknown Device";
}

export async function rotateRefreshToken(
  refreshToken: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const tokenHash = hashToken(refreshToken);
  const now = Date.now();

  const res = await pool.query<{ id: string; user_id: string; email: string; device_name: string; expires_at: string }>(
    `SELECT rt.id, rt.user_id, u.email, rt.device_name, rt.expires_at
     FROM refresh_tokens rt
     JOIN users u ON u.id = rt.user_id
     WHERE rt.token_hash = $1`,
    [tokenHash]
  );

  if (res.rows.length === 0) {
    throw new Error("Refresh token inválido.");
  }

  const row = res.rows[0];
  await pool.query("DELETE FROM refresh_tokens WHERE id = $1", [row.id]);

  if (Number(row.expires_at) < now) {
    throw new Error("Refresh token expirado.");
  }

  const accessToken = jwt.sign(
    { sub: row.user_id, email: row.email } satisfies AuthPayload,
    getJwtSecret(),
    { expiresIn: "15m" }
  );
  const newRefresh = crypto.randomBytes(48).toString("hex");
  const expiresAt = now + 30 * 24 * 60 * 60 * 1000;

  await pool.query(
    "INSERT INTO refresh_tokens (id, user_id, device_name, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [crypto.randomUUID(), row.user_id, row.device_name, hashToken(newRefresh), expiresAt, now]
  );

  return { accessToken, refreshToken: newRefresh, userId: row.user_id, email: row.email };
}

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    reply.code(401).send({ error: "Token em falta." });
    return;
  }

  const token = authHeader.slice("Bearer ".length).trim();
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as AuthPayload;
    (request as FastifyRequest & { user: AuthPayload }).user = decoded;
  } catch {
    reply.code(401).send({ error: "Token inválido ou expirado." });
  }
}
