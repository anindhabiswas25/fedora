import type { ConnectionOptions } from "bullmq";

/** BullMQ connection from REDIS_URL (default: the local compose Redis on 56379). */
export function redisConnection(
  url = process.env.REDIS_URL ?? "redis://127.0.0.1:56379",
): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    maxRetriesPerRequest: null,
  };
}
