import type { ServerResponse } from "node:http";

const userListeners = new Map<string, Set<ServerResponse>>();

export function subscribeUserSyncEvents(
  userId: string,
  res: ServerResponse
): () => void {
  let set = userListeners.get(userId);
  if (!set) {
    set = new Set<ServerResponse>();
    userListeners.set(userId, set);
  }
  set.add(res);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");

  const keepalive = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": ping\n\n");
    }
  }, 25_000);

  return () => {
    clearInterval(keepalive);
    const listeners = userListeners.get(userId);
    if (listeners) {
      listeners.delete(res);
      if (listeners.size === 0) {
        userListeners.delete(userId);
      }
    }
  };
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
  for (const res of listeners) {
    if (!res.writableEnded) {
      res.write(frame);
    }
  }
}
