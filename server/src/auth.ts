import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { OAuth2Client } from "google-auth-library";
import jwt from "jsonwebtoken";
import { pool } from "./db.js";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

function getAcceptedAudiences(): string[] {
  return [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_DESKTOP_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
  ]
    .map((s) => (s || "").trim())
    .filter(Boolean);
}

export function getPublicAuthConfig(): {
  googleClientId: string;
  desktopClientId: string;
  androidClientId: string;
  hasClientSecret: boolean;
  localRegistrationEnabled: boolean;
} {
  const webId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const desktopId = (process.env.GOOGLE_DESKTOP_CLIENT_ID || webId).trim();
  const androidId = (process.env.GOOGLE_ANDROID_CLIENT_ID || "").trim();
  const hasSecret = Boolean(
    (process.env.GOOGLE_CLIENT_SECRET || "").trim() ||
      (process.env.GOOGLE_DESKTOP_CLIENT_SECRET || "").trim()
  );
  const localRegistrationEnabled = process.env.ALLOW_LOCAL_REGISTRATION !== "false";
  return {
    googleClientId: webId,
    desktopClientId: desktopId,
    androidClientId: androidId,
    hasClientSecret: hasSecret,
    localRegistrationEnabled,
  };
}

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(`${salt}:${derivedKey.toString("hex")}`);
    });
  });
}

function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const [salt, keyHex] = storedHash.split(":");
    if (!salt || !keyHex) {
      resolve(false);
      return;
    }
    const keyBuf = Buffer.from(keyHex, "hex");
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else if (derivedKey.length !== keyBuf.length) resolve(false);
      else resolve(crypto.timingSafeEqual(derivedKey, keyBuf));
    });
  });
}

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
  authType?: "google" | "local";
  deviceName?: string;
}

async function issueTokensForUser(
  userId: string,
  identifier: string,
  authType: "google" | "local",
  deviceName: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const now = Date.now();
  const cleanDevice = device_nameOrDefault(deviceName);
  const accessToken = jwt.sign(
    { sub: userId, email: identifier, authType, deviceName: cleanDevice } satisfies AuthPayload,
    getJwtSecret(),
    { expiresIn: "15m" }
  );

  const refreshToken = crypto.randomBytes(48).toString("hex");
  const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
  await pool.query(
    "INSERT INTO refresh_tokens (id, user_id, device_name, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [crypto.randomUUID(), userId, cleanDevice, hashToken(refreshToken), expiresAt, now]
  );

  return { accessToken, refreshToken, userId, email: identifier };
}

export async function registerLocalUser(
  username: string,
  password: string,
  deviceName: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  if (process.env.ALLOW_LOCAL_REGISTRATION === "false") {
    throw new Error("Registo local desativado pelo administrador deste servidor.");
  }
  const cleanUser = username.trim().toLowerCase();
  if (!/^[a-z0-9._@-]{3,48}$/.test(cleanUser)) {
    throw new Error("Nome de utilizador inválido (3-48 caracteres: letras, números, . _ @ -).");
  }
  if (!password || password.length < 8) {
    throw new Error("A palavra-passe da conta deve ter pelo menos 8 caracteres.");
  }

  const existing = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE LOWER(username) = $1 OR LOWER(email) = $1",
    [cleanUser]
  );
  if (existing.rows.length > 0) {
    throw new Error("Já existe uma conta registada com esse utilizador.");
  }

  const userId = crypto.randomUUID();
  const pwHash = await hashPassword(password);
  const now = Date.now();
  await pool.query(
    `INSERT INTO users (id, email, username, password_hash, auth_type, created_at)
     VALUES ($1, $2, $3, $4, 'local', $5)`,
    [userId, cleanUser, cleanUser, pwHash, now]
  );

  return issueTokensForUser(userId, cleanUser, "local", deviceName);
}

export async function loginLocalUser(
  username: string,
  password: string,
  deviceName: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const cleanUser = username.trim().toLowerCase();
  if (!cleanUser || !password) {
    throw new Error("Utilizador e palavra-passe obrigatórios.");
  }
  const res = await pool.query<{
    id: string;
    email: string | null;
    username: string | null;
    password_hash: string | null;
    auth_type: string;
  }>(
    `SELECT id, email, username, password_hash, auth_type
     FROM users
     WHERE (LOWER(username) = $1 OR LOWER(email) = $1) AND auth_type = 'local'
     LIMIT 1`,
    [cleanUser]
  );
  const row = res.rows[0];
  if (!row || !row.password_hash) {
    throw new Error("Credenciais inválidas.");
  }
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) {
    throw new Error("Credenciais inválidas.");
  }
  const identifier = row.username || row.email || cleanUser;
  return issueTokensForUser(row.id, identifier, "local", deviceName);
}

export async function verifyGoogleAndIssueTokens(
  idToken: string,
  deviceName: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const audiences = getAcceptedAudiences();
  if (audiences.length === 0) {
    throw new Error("GOOGLE_CLIENT_ID não configurado no servidor.");
  }
  const ticket = await googleClient.verifyIdToken({
    idToken,
    audience: audiences,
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

  return issueTokensForUser(userId, email, "google", deviceName);
}

export async function exchangeGoogleCodeAndIssueTokens(
  code: string,
  codeVerifier: string,
  redirectUri: string,
  deviceName: string,
  requestedClientId?: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const { desktopClientId } = getPublicAuthConfig();
  const accepted = getAcceptedAudiences();
  const reqCid = (requestedClientId || "").trim();
  const usedClientId = reqCid || desktopClientId;

  if (!usedClientId) {
    throw new Error("GOOGLE_CLIENT_ID / GOOGLE_DESKTOP_CLIENT_ID não configurado no servidor.");
  }
  if (!accepted.includes(usedClientId)) {
    throw new Error("Client ID OAuth não autorizado neste servidor.");
  }

  const desktopSecret = (process.env.GOOGLE_DESKTOP_CLIENT_SECRET || "").trim();
  const webSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const secretCandidates = Array.from(
    new Set([desktopSecret, webSecret, ""].filter((v, idx, arr) => idx === arr.indexOf(v)))
  );

  let lastError = "Falha desconhecida no OAuth Google";
  let lastErrorCode = "";

  for (const candidateSecret of secretCandidates) {
    const params = new URLSearchParams({
      code: code.trim(),
      client_id: usedClientId,
      redirect_uri: redirectUri.trim(),
      code_verifier: codeVerifier.trim(),
      grant_type: "authorization_code",
    });
    if (candidateSecret) {
      params.set("client_secret", candidateSecret);
    }

    const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    const tokenData = (await tokenResp.json()) as {
      id_token?: string;
      error?: string;
      error_description?: string;
    };

    if (tokenResp.ok && !tokenData.error && tokenData.id_token) {
      return verifyGoogleAndIssueTokens(tokenData.id_token, deviceName);
    }

    lastErrorCode = tokenData.error || `HTTP_${tokenResp.status}`;
    lastError = tokenData.error_description || tokenData.error || `HTTP ${tokenResp.status}`;

    // Only retry another secret candidate if failure is due to client_secret mismatch/missing
    const retryableSecretErr =
      lastErrorCode === "invalid_client" ||
      lastError.toLowerCase().includes("client_secret");
    if (!retryableSecretErr) {
      break;
    }
  }

  if (lastError.toLowerCase().includes("client_secret is missing")) {
    throw new Error(
      "Falta definir GOOGLE_CLIENT_SECRET no .env do servidor CasaOS (copia o Client Secret do teu OAuth Client na Google Cloud Console e faz 'docker compose up -d')."
    );
  }
  if (lastErrorCode === "redirect_uri_mismatch" || lastError.toLowerCase().includes("redirect_uri_mismatch")) {
    throw new Error(
      "redirect_uri_mismatch na Google: usa um OAuth Client do tipo 'Desktop app' em GOOGLE_DESKTOP_CLIENT_ID ou adiciona http://127.0.0.1:53682/callback aos Authorized redirect URIs na Google Cloud Console."
    );
  }
  throw new Error(`Erro Google OAuth (${lastErrorCode}): ${lastError}`);
}

function device_nameOrDefault(name: string): string {
  return name?.trim() || "Unknown Device";
}

export async function rotateRefreshToken(
  refreshToken: string
): Promise<{ accessToken: string; refreshToken: string; userId: string; email: string }> {
  const tokenHash = hashToken(refreshToken);
  const now = Date.now();
  const GRACE_WINDOW_MS = 30_000;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const res = await client.query<{
      id: string;
      user_id: string;
      email: string | null;
      username: string | null;
      auth_type: string;
      device_name: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT rt.id, rt.user_id, u.email, u.username, u.auth_type, rt.device_name, rt.expires_at, rt.revoked_at
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1
       FOR UPDATE`,
      [tokenHash]
    );

    if (res.rows.length === 0) {
      await client.query("COMMIT");
      throw new Error("Refresh token inválido.");
    }

    const row = res.rows[0];
    const identifier = row.email || row.username || "";
    const authType: "google" | "local" = row.auth_type === "local" ? "local" : "google";
    if (authType === "google") {
      const allowed = getAllowedEmails();
      if (!allowed.has(identifier.toLowerCase())) {
        await client.query("DELETE FROM refresh_tokens WHERE user_id = $1", [row.user_id]);
        await client.query("COMMIT");
        throw new Error("Conta Google removida da allowlist deste servidor.");
      }
    }

    if (Number(row.expires_at) < now) {
      await client.query("DELETE FROM refresh_tokens WHERE id = $1", [row.id]);
      await client.query("COMMIT");
      throw new Error("Refresh token expirado.");
    }

    if (row.revoked_at !== null) {
      const elapsed = now - Number(row.revoked_at);
      if (elapsed > GRACE_WINDOW_MS) {
        // Possible token replay after grace window: revoke user tokens for this device
        await client.query(
          "DELETE FROM refresh_tokens WHERE user_id = $1 AND device_name = $2",
          [row.user_id, row.device_name]
        );
        await client.query("COMMIT");
        throw new Error("Refresh token reutilizado — faz login novamente.");
      }
    } else {
      await client.query("UPDATE refresh_tokens SET revoked_at = $1 WHERE id = $2", [now, row.id]);
    }

    const accessToken = jwt.sign(
      { sub: row.user_id, email: identifier, authType, deviceName: row.device_name } satisfies AuthPayload,
      getJwtSecret(),
      { expiresIn: "15m" }
    );
    const newRefresh = crypto.randomBytes(48).toString("hex");
    const expiresAt = now + 30 * 24 * 60 * 60 * 1000;

    await client.query(
      "INSERT INTO refresh_tokens (id, user_id, device_name, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto.randomUUID(), row.user_id, row.device_name, hashToken(newRefresh), expiresAt, now]
    );

    await client.query("COMMIT");
    return { accessToken, refreshToken: newRefresh, userId: row.user_id, email: identifier };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function revokeRefreshTokenByValue(
  refreshToken: string,
  userId?: string
): Promise<void> {
  const tokenHash = hashToken(refreshToken);
  if (userId) {
    await pool.query("DELETE FROM refresh_tokens WHERE user_id = $1 AND token_hash = $2", [
      userId,
      tokenHash,
    ]);
  } else {
    await pool.query("DELETE FROM refresh_tokens WHERE token_hash = $1", [tokenHash]);
  }
}

export async function listUserDevices(userId: string): Promise<
  Array<{ id: string; deviceName: string; createdAt: number; expiresAt: number }>
> {
  const now = Date.now();
  const res = await pool.query<{
    id: string;
    device_name: string;
    created_at: string;
    expires_at: string;
  }>(
    `SELECT id, device_name, created_at, expires_at
     FROM refresh_tokens
     WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2
     ORDER BY created_at DESC`,
    [userId, now]
  );
  return res.rows.map((r) => ({
    id: r.id,
    deviceName: r.device_name,
    createdAt: Number(r.created_at),
    expiresAt: Number(r.expires_at),
  }));
}

export async function revokeUserDevice(userId: string, tokenId: string): Promise<boolean> {
  const res = await pool.query("DELETE FROM refresh_tokens WHERE id = $1 AND user_id = $2", [
    tokenId,
    userId,
  ]);
  return (res.rowCount ?? 0) > 0;
}

export async function cleanupExpiredTokens(): Promise<number> {
  const now = Date.now();
  const graceCutoff = now - 60_000;
  const res = await pool.query(
    "DELETE FROM refresh_tokens WHERE expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $2)",
    [now, graceCutoff]
  );
  return res.rowCount ?? 0;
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
    if (decoded.authType !== "local") {
      const allowed = getAllowedEmails();
      if (!decoded.email || !allowed.has(decoded.email.toLowerCase())) {
        reply.code(403).send({ error: "Conta Google não autorizada na allowlist." });
        return;
      }
    }
    (request as FastifyRequest & { user: AuthPayload }).user = decoded;
  } catch {
    reply.code(401).send({ error: "Token inválido ou expirado." });
  }
}
