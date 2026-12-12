import type { ServerResponse } from "node:http";

const MAX_SSE_PER_USER = 16;
const userListeners = new Map<string, Set<ServerResponse>>();
const cleanupFns = new Map<ServerResponse, () => void>();

export function subscribeUserSyncEvents(
  userId: string,
  res: ServerResponse,
  corsOrigin?: string
): () => void {
  let set = userListeners.get(userId);
  if (!set) {
    set = new Set<ServerResponse>();
    userListeners.set(userId, set);
  }

  // Cap concurrent SSE sockets per user by evicting oldest stale listener
  while (set.size >= MAX_SSE_PER_USER) {
    const oldest = set.values().next().value;
    if (!oldest) break;
    cleanupFns.get(oldest)?.();
    if (!oldest.writableEnded) {
      oldest.end();
    }
  }

  set.add(res);

  const headers: Record<string, string> = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Vary"] = "Origin";
  }
  res.writeHead(200, headers);
  res.write(": connected\n\n");

  const keepalive = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(": ping\n\n");
      } catch {
        cleanup();
      }
    }
  }, 25_000);
  keepalive.unref();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(keepalive);
    cleanupFns.delete(res);
    const listeners = userListeners.get(userId);
    if (listeners) {
      listeners.delete(res);
      if (listeners.size === 0) {
        userListeners.delete(userId);
      }
    }
  };
  res.on("error", cleanup);
  cleanupFns.set(res, cleanup);
  return cleanup;
}

export function closeUserSyncEvents(userId: string): void {
  const listeners = userListeners.get(userId);
  if (!listeners) return;
  for (const res of Array.from(listeners)) {
    cleanupFns.get(res)?.();
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {
        // ignore broken socket on close
      }
    }
  }
}

export function closeAllSyncEvents(): void {
  for (const [res, cleanup] of Array.from(cleanupFns.entries())) {
    cleanup();
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
  }
}

export function notifyUserSyncUpdated(
  userId: string,
  latestRevision: number,
  deviceName?: string
): void {
  const listeners = userListeners.get(userId);
  if (!listeners || listeners.size === 0) return;

  const payload = JSON.stringify({
    latestRevision,
    deviceName: deviceName || null,
    timestamp: Date.now(),
  });
  const frame = `event: sync\ndata: ${payload}\n\n`;
  for (const res of Array.from(listeners)) {
    if (!res.writableEnded) {
      try {
        res.write(frame);
      } catch {
        cleanupFns.get(res)?.();
      }
    }
  }
}
