import { describe, expect, it } from "vitest";

import { createCallApi } from "./call-api";

const CALL_ID = "11111111-1111-4111-8111-111111111111";
const CALLER = "22222222-2222-4222-8222-222222222222";
const ORB = "33333333-3333-4333-8333-333333333333";
const CALL = {
  id: CALL_ID,
  status: "ringing",
  caller_client_id: CALLER,
  caller_kind: "browser",
  callee_client_ids: [ORB],
  sealed_call_key: "enc:v1:k1:nonce:ct",
  created_at: "2026-12-18T10:00:00.000Z",
  answered_at: null,
  ended_at: null,
};
const REQUEST = { callee_client_id: ORB, sealed_call_key: "enc:v1:k1:nonce:ct" };

interface Sent {
  path: string;
  init: RequestInit | undefined;
}

function setup(reply: (path: string) => Response | Promise<Response>, deviceId: string | null = "device-1") {
  const sent: Sent[] = [];
  const calls = createCallApi({
    api: {
      request: async (path, init) => {
        sent.push({ path, init });
        return reply(path);
      },
    },
    getDeviceId: async () => deviceId,
  });
  return { calls, sent };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const header = (sent: Sent, name: string): string | undefined =>
  (sent.init?.headers as Record<string, string> | undefined)?.[name];

describe("the call routes", () => {
  it("reads whether calls are offered, and takes anything else as off", async () => {
    expect(await setup(() => json({ is_enabled: true })).calls.getConfig()).toEqual({ is_enabled: true });
    expect(await setup(() => json({ error: "x" }, 403)).calls.getConfig()).toEqual({ is_enabled: false });
    expect(await setup(() => json({ nope: 1 })).calls.getConfig()).toEqual({ is_enabled: false });
    expect(
      await setup(() => {
        throw new Error("offline");
      }).calls.getConfig(),
    ).toEqual({ is_enabled: false });
  });

  it("starts a call, naming this install", async () => {
    const { calls, sent } = setup(() => json({ call: CALL, rtc: { url: "wss://rtc.example", token: "t" } }, 201));
    const result = await calls.start(REQUEST);
    expect(result).toMatchObject({ ok: true, join: { call: { id: CALL_ID }, rtc: { token: "t" } } });
    expect(sent[0]!.path).toBe("/api/calls");
    expect(sent[0]!.init?.method).toBe("POST");
    expect(header(sent[0]!, "x-dodi-device-id")).toBe("device-1");
    expect(JSON.parse(String(sent[0]!.init?.body))).toEqual(REQUEST);
  });

  it.each([
    ["NOT_ENABLED", 409, "not_enabled"],
    ["BUSY", 409, "busy"],
    ["NOT_REACHABLE", 409, "not_reachable"],
    ["UNKNOWN_CLIENT", 400, "unknown_client"],
    ["SOMETHING_NEW", 409, "failed"],
  ] as const)("reports a refusal: %s", async (code, status, expected) => {
    const { calls } = setup(() => json({ error: code.toLowerCase(), code }, status));
    expect(await calls.start(REQUEST)).toEqual({ ok: false, code: expected });
  });

  it("fails on an answer it does not understand, or none", async () => {
    expect(await setup(() => json({ call: { id: "x" } }, 201)).calls.start(REQUEST)).toEqual({ ok: false, code: "failed" });
    expect(await setup(() => new Response("oops", { status: 500 })).calls.start(REQUEST)).toEqual({ ok: false, code: "failed" });
    expect(
      await setup(() => {
        throw new Error("offline");
      }).calls.start(REQUEST),
    ).toEqual({ ok: false, code: "failed" });
  });

  it("asks nothing of the platform before this install has a device id", async () => {
    const { calls, sent } = setup(() => json({}), null);
    expect(await calls.start(REQUEST)).toEqual({ ok: false, code: "unknown_client" });
    expect(await calls.get(CALL_ID)).toBeNull();
    await calls.end(CALL_ID);
    expect(sent).toEqual([]);
  });

  it("reads a call, or null when it can't", async () => {
    const { calls, sent } = setup(() => json(CALL));
    expect(await calls.get(CALL_ID)).toMatchObject({ id: CALL_ID, status: "ringing" });
    expect(sent[0]!.path).toBe(`/api/calls/${CALL_ID}`);
    expect(header(sent[0]!, "x-dodi-device-id")).toBe("device-1");

    expect(await setup(() => json({ error: "not_found" }, 404)).calls.get(CALL_ID)).toBeNull();
    expect(await setup(() => json({ id: CALL_ID })).calls.get(CALL_ID)).toBeNull();
    expect(
      await setup(() => {
        throw new Error("offline");
      }).calls.get(CALL_ID),
    ).toBeNull();
  });

  it("ends a call and never throws", async () => {
    const { calls, sent } = setup(() => new Response(null, { status: 204 }));
    await calls.end(CALL_ID, { keepalive: true });
    expect(sent[0]).toMatchObject({ path: `/api/calls/${CALL_ID}/end`, init: { method: "POST", keepalive: true } });
    expect(header(sent[0]!, "x-dodi-device-id")).toBe("device-1");

    await expect(
      setup(() => {
        throw new Error("offline");
      }).calls.end(CALL_ID),
    ).resolves.toBeUndefined();
  });
});
