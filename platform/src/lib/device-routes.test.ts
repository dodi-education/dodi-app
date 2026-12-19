import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Tripwire: every route a dodi device (orb, explorer) can reach, and how.
 * `kid` = only for a kid the device was allowed. Opening a route to devices is
 * a deliberate change to this list, never a side effect.
 */
const DEVICE_ROUTES: Record<string, string[]> = {
  "authorized-clients/self/context/route.ts": ["any"],
  "authorized-clients/self/events/route.ts": ["any"],
  "authorized-clients/self/route.ts": ["any", "any"],
  "calls/[id]/accept/route.ts": ["orb"],
  "calls/[id]/decline/route.ts": ["orb"],
  "calls/[id]/end/route.ts": ["orb"],
  "calls/availability/route.ts": ["orb"],
  "calls/current/route.ts": ["orb"],
  "calls/route.ts": ["orb"],
  "calls/targets/route.ts": ["orb"],
  "kids/[id]/memories/route.ts": ["kid"],
  "kids/[id]/memory-sync/route.ts": ["kid"],
  "kids/[id]/route.ts": ["kid"],
  "kids/[id]/transcripts/route.ts": ["kid", "kid"],
  "kids/route.ts": ["any"],
  "vault/data-keys/route.ts": ["orb"],
  "vault/keys/route.ts": ["orb"],
  "whoami/route.ts": ["any"],
};

const API_DIR = path.join(__dirname, "..", "app", "api");

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === "route.ts" ? [full] : [];
  });
}

describe("device-reachable routes", () => {
  it("match the reviewed list", () => {
    const found: Record<string, string[]> = {};
    for (const file of routeFiles(API_DIR)) {
      const access = [
        ...readFileSync(file, "utf8").matchAll(/\bdevice: (?:"([^"]+)"|(\{ kidId))/g),
      ].map((m) => m[1] ?? "kid");
      if (access.length > 0) found[path.relative(API_DIR, file)] = access;
    }
    expect(found).toEqual(DEVICE_ROUTES);
  });
});
