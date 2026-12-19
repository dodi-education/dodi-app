import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthorizedClientKind } from "@dodi/types/database";

const holder = vi.hoisted(() => ({ serviceDb: null as unknown }));
vi.mock("@/lib/db", () => ({
  get serviceDb() {
    return holder.serviceDb;
  },
}));
vi.mock("@/lib/error-logs", () => ({ logServerError: vi.fn() }));

import type { AuthContext } from "@/lib/resolve-auth";
import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import { joinCall, resolveCallClient } from "./call-api";

let t: TestDatabase;
let seq = 0;
let accountId: string;

beforeAll(async () => {
  t = await createTestDb();
  holder.serviceDb = t.serviceDb;
}, 60_000);
afterAll(async () => {
  await t?.close();
});
beforeEach(async () => {
  accountId = await t.createAccount(`call-api-${(seq += 1)}@example.com`);
});
afterEach(() => vi.unstubAllEnvs());

async function newClient(account: string, kind: AuthorizedClientKind, status: "active" | "revoked" = "active") {
  const deviceId = `${kind}-${(seq += 1)}`;
  const row = await t.serviceDb
    .insertInto("authorized_clients")
    .values({ account_id: account, device_id: deviceId, kem_public_key: "k", sign_public_key: "s", kind, status })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, deviceId };
}

const parent = (): AuthContext => ({ accountId, db: t.scopedDb(accountId), via: "user", scopes: null, userId: "u", role: "owner" });
const request = (deviceId?: string): Request =>
  new Request("https://platform.test/api/calls", { headers: deviceId ? { "x-dodi-device-id": deviceId } : {} });
const outcome = async (auth: AuthContext, deviceId?: string): Promise<unknown> => {
  const result = await resolveCallClient(auth, request(deviceId));
  return result instanceof Response ? [result.status, ((await result.json()) as { code?: string }).code] : result;
};

describe("the client behind a call request", () => {
  it("is the parent's own browser or app, named by its device id", async () => {
    const browser = await newClient(accountId, "browser");
    const app = await newClient(accountId, "app");
    expect(await outcome(parent(), browser.deviceId)).toEqual({ clientId: browser.id });
    expect(await outcome(parent(), app.deviceId)).toEqual({ clientId: app.id });
  });

  it("is refused without a device id, with one of another family, a removed one, or a dodi device's", async () => {
    const otherFamily = await t.createAccount(`call-api-other-${(seq += 1)}@example.com`);
    const theirs = await newClient(otherFamily, "browser");
    const removed = await newClient(accountId, "browser", "revoked");
    const orb = await newClient(accountId, "orb");
    for (const deviceId of [undefined, "nobody", theirs.deviceId, removed.deviceId, orb.deviceId]) {
      expect(await outcome(parent(), deviceId), String(deviceId)).toEqual([400, "UNKNOWN_CLIENT"]);
    }
  });

  it("is the Orb itself for a device request, whatever header it sends", async () => {
    const orb = await newClient(accountId, "orb");
    const browser = await newClient(accountId, "browser");
    const device: AuthContext = { accountId, db: t.scopedDb(accountId), via: "orb", scopes: null, deviceId: orb.deviceId, kidIds: [] };
    expect(await outcome(device, browser.deviceId)).toEqual({ clientId: orb.id });
    const gone: AuthContext = { ...device, deviceId: "removed-orb" };
    expect(await outcome(gone)).toEqual([401, "DEVICE_UNPAIRED"]);
  });

  it("is never an agent", async () => {
    const agent: AuthContext = { accountId, db: t.scopedDb(accountId), via: "agent", scopes: new Set(), deviceId: "a" };
    expect(await outcome(agent)).toEqual([403, undefined]);
  });
});

describe("the way into a call's room", () => {
  const call = { id: "call-1" } as Parameters<typeof joinCall>[0];

  it("is a token for this client and this call's room", () => {
    vi.stubEnv("RTC_SERVICE_URL", "wss://rtc.example");
    vi.stubEnv("RTC_API_KEY", "key");
    vi.stubEnv("RTC_API_SECRET", "secret");
    const join = joinCall(call, "client-1")!;
    expect(join.rtc.url).toBe("wss://rtc.example");
    const payload = JSON.parse(Buffer.from(join.rtc.token.split(".")[1], "base64url").toString("utf8")) as {
      sub: string;
      video: { room: string };
    };
    expect([payload.sub, payload.video.room]).toEqual(["client-1", "call-1"]);
  });

  it("does not exist without an rtc server", () => {
    vi.stubEnv("RTC_SERVICE_URL", "");
    vi.stubEnv("RTC_API_KEY", "");
    vi.stubEnv("RTC_API_SECRET", "");
    expect(joinCall(call, "client-1")).toBeNull();
  });
});
