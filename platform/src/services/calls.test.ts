import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { RING_TIMEOUT_SECONDS } from "@dodi/protocol/calls";
import type { AuthorizedClientKind } from "@dodi/types/database";

import { PG_UNIQUE_VIOLATION } from "@/lib/db-errors";
import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import { listAuthorizedClients, revokeClient } from "./authorized-clients";
import {
  CallError,
  acceptCall,
  areCallsEnabled,
  declineCall,
  endCall,
  expireCalls,
  getCall,
  getCurrentCall,
  listCallTargets,
  setCanTakeCalls,
  startCall,
} from "./calls";

let t: TestDatabase;
let seq = 0;
let accountId: string;
/** Two Orbs that take calls and the browser a parent calls from. */
let kitchen: string;
let bedroom: string;
let browser: string;
let announced: Array<Record<string, string>>;
let stopListening: () => Promise<void>;

const KEY = "enc:v1:k1:bm9uY2U:Y2lwaGVydGV4dA";

beforeAll(async () => {
  t = await createTestDb();
  stopListening = await t.listen("device_events", (payload) => announced.push(JSON.parse(payload)));
}, 60_000);

afterAll(async () => {
  await stopListening?.();
  await t?.close();
});

async function newClient(
  account: string,
  kind: AuthorizedClientKind,
  over: { canTakeCalls?: boolean } = {},
): Promise<string> {
  const row = await t.serviceDb
    .insertInto("authorized_clients")
    .values({
      account_id: account,
      device_id: `${kind}-${(seq += 1)}`,
      kem_public_key: "k",
      sign_public_key: "s",
      kind,
      status: "active",
      can_take_calls: over.canTakeCalls ?? (kind === "orb"),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

beforeEach(async () => {
  accountId = await t.createAccount(`calls-${(seq += 1)}@example.com`);
  kitchen = await newClient(accountId, "orb");
  bedroom = await newClient(accountId, "orb");
  browser = await newClient(accountId, "browser");
  announced = [];
});

const db = () => t.scopedDb(accountId);
const place = (from: string, to: string, now?: Date) =>
  startCall(db(), { accountId, callerClientId: from, calleeClientId: to, sealedCallKey: KEY }, now);
const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof CallError) return error.code;
    throw error;
  }
  return "no error";
};
const row = (id: string) => t.serviceDb.selectFrom("calls").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
const ringOf = (callId: string, clientId: string) =>
  t.serviceDb
    .selectFrom("call_rings")
    .select("status")
    .where("call_id", "=", callId)
    .where("client_id", "=", clientId)
    .executeTakeFirstOrThrow();
/** What was announced while `run` ran, as "type → client". */
async function heard(run: () => Promise<unknown>): Promise<string[]> {
  announced = [];
  await run();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const name = (id: string) => ({ [kitchen]: "kitchen", [bedroom]: "bedroom", [browser]: "browser" })[id] ?? id;
  return [...new Set(announced.map((event) => `${event.type} → ${name(event.client_id)}`))].sort();
}

describe("the switch", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("needs both the flag and an rtc server", async () => {
    const flag = (isEnabled: boolean) =>
      t.serviceDb.updateTable("platform_config").set({ value: { is_enabled: isEnabled } }).where("key", "=", "calls").execute();
    vi.stubEnv("RTC_SERVICE_URL", "wss://rtc.example");
    vi.stubEnv("RTC_API_KEY", "key");
    vi.stubEnv("RTC_API_SECRET", "secret");
    expect(await areCallsEnabled(t.serviceDb)).toBe(false); // the migration leaves it off
    await flag(true);
    expect(await areCallsEnabled(t.serviceDb)).toBe(true);
    vi.stubEnv("RTC_API_SECRET", "");
    vi.stubEnv("RTC_API_KEY", "");
    vi.stubEnv("RTC_SERVICE_URL", "");
    expect(await areCallsEnabled(t.serviceDb)).toBe(false);
    await flag(false);
  });
});

describe("who can be called", () => {
  it("only the family's other devices that switched calls on", async () => {
    const silent = await newClient(accountId, "orb", { canTakeCalls: false });
    const otherFamily = await t.createAccount(`calls-other-${(seq += 1)}@example.com`);
    await newClient(otherFamily, "orb");
    const targets = await listCallTargets(db(), { accountId, exceptClientId: kitchen });
    expect(targets).toEqual([{ id: bedroom, kind: "orb", name: null, kid_ids: [] }]);
    expect(targets.map((target) => target.id)).not.toContain(silent);

    await setCanTakeCalls(db(), { accountId, clientId: silent, canTakeCalls: true });
    expect((await listCallTargets(db(), { accountId, exceptClientId: kitchen })).map((x) => x.id)).toEqual([bedroom, silent]);
  });

  it("is shown in the Access list, and never for a browser", async () => {
    const list = await listAuthorizedClients(db(), t.serviceDb, accountId);
    const canTake = Object.fromEntries(list.map((client) => [client.id, client.can_take_calls]));
    expect(canTake).toMatchObject({ [kitchen]: true, [bedroom]: true, [browser]: false });
  });

  it("a device can only switch itself, within its own family", async () => {
    const otherFamily = await t.createAccount(`calls-other-${(seq += 1)}@example.com`);
    const theirs = await newClient(otherFamily, "orb", { canTakeCalls: false });
    await setCanTakeCalls(db(), { accountId, clientId: theirs, canTakeCalls: true });
    expect(await listCallTargets(t.scopedDb(otherFamily), { accountId: otherFamily, exceptClientId: kitchen })).toEqual([]);
  });
});

describe("a call from the app to an Orb", () => {
  it("rings the Orb, is accepted there and hung up by the parent", async () => {
    let callId = "";
    expect(
      await heard(async () => {
        callId = (await place(browser, kitchen)).id;
      }),
    ).toEqual(["call → kitchen"]);
    const ringing = (await getCurrentCall(db(), { accountId, clientId: kitchen }))!;
    expect(ringing).toMatchObject({
      id: callId,
      status: "ringing",
      caller_client_id: browser,
      caller_kind: "browser",
      callee_client_ids: [kitchen],
      sealed_call_key: KEY,
    });

    expect(await heard(() => acceptCall(db(), { accountId, callId, clientId: kitchen }))).toEqual([
      "call → browser",
      "call → kitchen",
    ]);
    expect(await getCall(db(), { accountId, callId, clientId: browser })).toMatchObject({ status: "answered" });
    expect((await row(callId)).answered_by_client_id).toBe(kitchen);

    expect(await heard(() => endCall(db(), { accountId, callId, clientId: browser }))).toEqual([
      "call → browser",
      "call → kitchen",
    ]);
    const over = await row(callId);
    expect(over.status).toBe("ended");
    expect(over.sealed_call_key).toBeNull(); // the key is gone with the call
    expect(over.ended_at).not.toBeNull();
    expect((await ringOf(callId, kitchen)).status).toBe("stopped");
    expect(await getCurrentCall(db(), { accountId, clientId: kitchen })).toBeNull();
    expect((await getCall(db(), { accountId, callId, clientId: browser }))!.sealed_call_key).toBeNull();
  });

  it("cannot go to a browser, an app, itself, a silent, removed or foreign device", async () => {
    const app = await newClient(accountId, "app");
    const silent = await newClient(accountId, "orb", { canTakeCalls: false });
    const removed = await newClient(accountId, "orb");
    await revokeClient(db(), t.serviceDb, accountId, removed);
    const otherFamily = await t.createAccount(`calls-other-${(seq += 1)}@example.com`);
    const theirs = await newClient(otherFamily, "orb");
    for (const target of [browser, app, silent, removed, theirs]) {
      expect(await refusal(() => place(browser, target)), target).toBe("not_reachable");
    }
    expect(await refusal(() => place(kitchen, kitchen))).toBe("not_reachable");
    expect(await t.serviceDb.selectFrom("calls").select("id").where("caller_account_id", "=", accountId).execute()).toEqual([]);
  });

  it("is hidden from the family's other clients and from other families", async () => {
    const call = await place(browser, kitchen);
    expect(await getCall(db(), { accountId, callId: call.id, clientId: bedroom })).toBeNull();
    expect(await getCurrentCall(db(), { accountId, clientId: bedroom })).toBeNull();
    const otherFamily = await t.createAccount(`calls-other-${(seq += 1)}@example.com`);
    const theirs = await newClient(otherFamily, "orb");
    const strangers = t.scopedDb(otherFamily);
    expect(await getCall(strangers, { accountId: otherFamily, callId: call.id, clientId: theirs })).toBeNull();
    // Row-level security, behind the service: nothing to see and nothing to change.
    expect(await strangers.selectFrom("calls").select("id").execute()).toEqual([]);
    expect(await strangers.selectFrom("call_rings").select("id").execute()).toEqual([]);
    await strangers.updateTable("calls").set({ status: "ended", sealed_call_key: null }).where("id", "=", call.id).execute();
    expect((await row(call.id)).status).toBe("ringing");
    expect(await refusal(() => acceptCall(strangers, { accountId: otherFamily, callId: call.id, clientId: theirs }))).toBe(
      "not_ringing",
    );
    expect(await refusal(() => endCall(strangers, { accountId: otherFamily, callId: call.id, clientId: theirs }))).toBe(
      "not_found",
    );
  });
});

describe("a call from one Orb to another", () => {
  it("can be declined", async () => {
    const call = await place(kitchen, bedroom);
    expect(call.caller_kind).toBe("orb");
    expect(await heard(() => declineCall(db(), { accountId, callId: call.id, clientId: bedroom }))).toEqual([
      "call → bedroom",
      "call → kitchen",
    ]);
    expect(await row(call.id)).toMatchObject({ status: "declined", sealed_call_key: null });
    expect((await ringOf(call.id, bedroom)).status).toBe("declined");
    expect(await getCurrentCall(db(), { accountId, clientId: kitchen })).toBeNull();
    // Declining again, or accepting afterwards, changes nothing.
    await declineCall(db(), { accountId, callId: call.id, clientId: bedroom });
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: bedroom }))).toBe("not_ringing");
  });

  it("is turned away by a device that cannot ring", async () => {
    const call = await place(kitchen, bedroom);
    await declineCall(db(), { accountId, callId: call.id, clientId: bedroom, reason: "unavailable" });
    expect((await ringOf(call.id, bedroom)).status).toBe("unavailable");
    expect((await row(call.id)).status).toBe("declined");
  });

  it("can be cancelled by the caller while it rings", async () => {
    const call = await place(kitchen, bedroom);
    expect(await heard(() => endCall(db(), { accountId, callId: call.id, clientId: kitchen }))).toEqual([
      "call → bedroom",
      "call → kitchen",
    ]);
    expect(await row(call.id)).toMatchObject({ status: "cancelled", sealed_call_key: null });
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: bedroom }))).toBe("not_ringing");
    await endCall(db(), { accountId, callId: call.id, clientId: kitchen }); // again: fine
    expect((await row(call.id)).status).toBe("cancelled");
  });

  it("is hung up by the called Orb, and declined when it ends a ringing one", async () => {
    const first = await place(kitchen, bedroom);
    await acceptCall(db(), { accountId, callId: first.id, clientId: bedroom });
    await endCall(db(), { accountId, callId: first.id, clientId: bedroom });
    expect((await row(first.id)).status).toBe("ended");

    const second = await place(kitchen, bedroom);
    await endCall(db(), { accountId, callId: second.id, clientId: bedroom });
    expect((await row(second.id)).status).toBe("declined");
  });

  it("can only be taken once, and only by the device it rings on", async () => {
    const call = await place(kitchen, bedroom);
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: kitchen }))).toBe("not_ringing");
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: browser }))).toBe("not_ringing");
    await acceptCall(db(), { accountId, callId: call.id, clientId: bedroom });
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: bedroom }))).toBe("not_ringing");
    // Someone who is not in the call cannot end it.
    expect(await refusal(() => endCall(db(), { accountId, callId: call.id, clientId: browser }))).toBe("not_found");
    expect((await row(call.id)).status).toBe("answered");
  });

  it("finds both devices taken while it lasts", async () => {
    const call = await place(kitchen, bedroom);
    expect(await refusal(() => place(bedroom, kitchen))).toBe("busy"); // the called one is in it
    expect(await refusal(() => place(browser, kitchen))).toBe("not_reachable");
    expect(await refusal(() => place(browser, bedroom))).toBe("not_reachable");
    await acceptCall(db(), { accountId, callId: call.id, clientId: bedroom });
    expect(await refusal(() => place(bedroom, kitchen))).toBe("busy");
    expect(await refusal(() => place(browser, bedroom))).toBe("not_reachable");
    await endCall(db(), { accountId, callId: call.id, clientId: kitchen });
    expect((await place(browser, bedroom)).status).toBe("ringing");
  });

  it("ends a call its caller lost when that caller places the next one", async () => {
    // A reloaded page or a restarted device never said it was done.
    const ringing = await place(browser, kitchen);
    const next = await place(browser, bedroom);
    expect(await row(ringing.id)).toMatchObject({ status: "cancelled", sealed_call_key: null });
    expect((await ringOf(ringing.id, kitchen)).status).toBe("stopped");
    await acceptCall(db(), { accountId, callId: next.id, clientId: bedroom });
    const again = await place(browser, bedroom);
    expect((await row(next.id)).status).toBe("ended");
    expect(again.status).toBe("ringing");
    expect((await getCurrentCall(db(), { accountId, clientId: bedroom }))!.id).toBe(again.id);
  });

  it("is kept to one live call per device by the database, should two be placed at the same moment", async () => {
    // The check in startCall cannot see a call that is being placed right now;
    // these two indexes are what stops the second one, and startCall reads them by name.
    const first = await place(kitchen, bedroom);
    const secondCall = (callerClientId: string) =>
      t.serviceDb
        .insertInto("calls")
        .values({ caller_account_id: accountId, callee_account_id: accountId, caller_client_id: callerClientId, sealed_call_key: KEY })
        .returning("id")
        .executeTakeFirstOrThrow();
    // (The in-process test database throws its own error class, so the fields are compared directly.)
    const sameCaller = await secondCall(kitchen).catch((error: unknown) => error);
    expect(sameCaller).toMatchObject({ code: PG_UNIQUE_VIOLATION, constraint: "calls_one_live_per_caller_key" });
    const other = await secondCall(browser);
    const sameCallee = await t.serviceDb
      .insertInto("call_rings")
      .values({ call_id: other.id, account_id: accountId, client_id: bedroom })
      .execute()
      .catch((error: unknown) => error);
    expect(sameCallee).toMatchObject({ code: PG_UNIQUE_VIOLATION, constraint: "call_rings_one_live_per_client_key" });
    // Once the first call is over, the device is free again.
    await endCall(db(), { accountId, callId: first.id, clientId: kitchen });
    await t.serviceDb.insertInto("call_rings").values({ call_id: other.id, account_id: accountId, client_id: bedroom }).execute();
  });
});

describe("a call nobody ends", () => {
  const start = new Date("2026-12-18T10:00:00Z");
  const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);

  it("is missed once it rang long enough, and no longer rings", async () => {
    const call = await place(kitchen, bedroom, start);
    expect(await getCurrentCall(db(), { accountId, clientId: bedroom }, after(RING_TIMEOUT_SECONDS))).not.toBeNull();
    const late = after(RING_TIMEOUT_SECONDS + 10);
    // Before the sweeper ran: the ring no longer counts and cannot be taken.
    expect(await getCurrentCall(db(), { accountId, clientId: bedroom }, late)).toBeNull();
    expect(await refusal(() => acceptCall(db(), { accountId, callId: call.id, clientId: bedroom }, late))).toBe("not_ringing");
    expect((await ringOf(call.id, bedroom)).status).toBe("ringing"); // the refused accept changed nothing

    expect(await heard(() => expireCalls(t.serviceDb, late))).toEqual(["call → bedroom", "call → kitchen"]);
    expect(await row(call.id)).toMatchObject({ status: "missed", sealed_call_key: null });
    expect((await ringOf(call.id, bedroom)).status).toBe("stopped");
  });

  it("does not block the next call when the sweeper is late", async () => {
    await place(kitchen, bedroom, start);
    const next = await place(kitchen, bedroom, after(RING_TIMEOUT_SECONDS + 10));
    expect(next.status).toBe("ringing");
  });

  it("ends after the longest call length, and old records go", async () => {
    const call = await place(kitchen, bedroom, start);
    await acceptCall(db(), { accountId, callId: call.id, clientId: bedroom }, after(5));
    await expireCalls(t.serviceDb, after(3000));
    expect((await row(call.id)).status).toBe("answered");
    await expireCalls(t.serviceDb, after(3700));
    expect((await row(call.id)).status).toBe("ended");

    const kept = await expireCalls(t.serviceDb, after(29 * 24 * 3600));
    expect(kept.deleted).toBe(0);
    const swept = await expireCalls(t.serviceDb, after(31 * 24 * 3600));
    expect(swept.deleted).toBeGreaterThanOrEqual(1);
    expect(await t.serviceDb.selectFrom("calls").select("id").where("id", "=", call.id).execute()).toEqual([]);
  });

  it("can still be cancelled when a parent removed the called device meanwhile", async () => {
    const call = await place(browser, kitchen);
    await revokeClient(db(), t.serviceDb, accountId, kitchen);
    expect(await refusal(() => place(browser, kitchen))).toBe("not_reachable");
    expect((await row(call.id)).status).toBe("ringing"); // a refused call changes nothing
    await endCall(db(), { accountId, callId: call.id, clientId: browser });
    expect((await row(call.id)).status).toBe("cancelled");
    expect((await place(browser, bedroom)).status).toBe("ringing");
  });
});
