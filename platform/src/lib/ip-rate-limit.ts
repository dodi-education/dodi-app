import { clientIp } from "./client-ip";

/**
 * A small per-address limit for public routes that have no account to count
 * against (a device redeeming a pairing code). In memory: the platform runs as
 * one process, and a restart only gives an attacker one more window.
 */
export function createIpRateLimit(options: { limit: number; windowMs: number }): (request: Request, now?: number) => boolean {
  const counts = new Map<string, { count: number; resetAt: number }>();
  return (request, now = Date.now()) => {
    if (counts.size > 10_000) {
      for (const [key, entry] of counts) if (entry.resetAt <= now) counts.delete(key);
    }
    const key = clientIp(request) ?? "unknown";
    const entry = counts.get(key);
    if (!entry || entry.resetAt <= now) {
      counts.set(key, { count: 1, resetAt: now + options.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= options.limit;
  };
}
