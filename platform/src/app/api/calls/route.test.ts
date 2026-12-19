import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/calls: the door of placing a call. Who gets in (Orbs, owners and
 * co-parents), the switch, the calling client, the cap, and how the service's
 * refusals reach the client. The service tests cover the call itself.
 */

const { enabledMock, startMock, rateLimitMock, clientMock, joinMock } = vi.hoisted(() => ({
  enabledMock: vi.fn(),
  startMock: vi.fn(),
  rateLimitMock: vi.fn(),
  clientMock: vi.fn(),
  joinMock: vi.fn(),
}));

vi.mock("@/lib/resolve-auth", () => ({
  requireAuth: vi.fn(async () => ({ accountId: "acc-1", db: {}, via: "user" })),
}));
vi.mock("@/lib/db", () => ({ serviceDb: {} }));
vi.mock("@/lib/error-logs", () => ({
  serverErrorResponse: vi.fn(() => new Response(JSON.stringify({ error: "server" }), { status: 500 })),
}));
vi.mock("@/services/rate-limits", () => ({ consumeRateLimit: rateLimitMock }));
vi.mock("@/services/calls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/calls")>();
  return { CallError: actual.CallError, areCallsEnabled: enabledMock, startCall: startMock };
});
vi.mock("@/lib/call-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/call-api")>();
  return { ...actual, resolveCallClient: clientMock, joinCall: joinMock };
});

import { NextResponse } from "next/server";

import { requireAuth } from "@/lib/resolve-auth";
import { CallError } from "@/services/calls";

import { POST } from "./route";

const ORB = "5b6f0a53-7f0a-4b53-9a53-000000000001";
const CALL = { id: "5b6f0a53-7f0a-4b53-9a53-000000000002", status: "ringing" };
const VALID = { callee_client_id: ORB, sealed_call_key: "enc:v1:k1:bm9uY2U:Y2lwaGVydGV4dA" };

const post = (body: unknown): Request =>
  new Request("https://platform.test/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  enabledMock.mockResolvedValue(true);
  clientMock.mockResolvedValue({ clientId: "client-1" });
  rateLimitMock.mockResolvedValue({ allowed: true });
  startMock.mockResolvedValue(CALL);
  joinMock.mockReturnValue({ call: CALL, rtc: { url: "wss://rtc.test", token: "t" } });
});

describe("POST /api/calls", () => {
  it("lets Orbs, owners and co-parents in, nobody else", async () => {
    await POST(post(VALID));
    expect(requireAuth).toHaveBeenCalledWith(expect.anything(), { device: "orb", roles: ["owner", "co_parent"] });
  });

  it("places the call and hands back the way into its room", async () => {
    const response = await POST(post(VALID));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ call: CALL, rtc: { url: "wss://rtc.test", token: "t" } });
    expect(startMock).toHaveBeenCalledWith(
      {},
      { accountId: "acc-1", callerClientId: "client-1", calleeClientId: ORB, sealedCallKey: VALID.sealed_call_key },
    );
    expect(joinMock).toHaveBeenCalledWith(CALL, "client-1");
    expect(rateLimitMock).toHaveBeenCalledWith({}, { accountId: "acc-1", bucket: "call_start", limit: 60, windowMs: 3_600_000 });
  });

  it("refuses a body that is not a call, before anything else happens", async () => {
    for (const body of ["not json", {}, { ...VALID, callee_client_id: "kitchen" }, { ...VALID, sealed_call_key: "the key in plain" }]) {
      const response = await POST(post(body));
      expect(response.status).toBe(400);
    }
    expect(startMock).not.toHaveBeenCalled();
    expect(rateLimitMock).not.toHaveBeenCalled();
  });

  it("says so when calls are switched off, or no rtc server is there", async () => {
    enabledMock.mockResolvedValue(false);
    const off = await POST(post(VALID));
    expect([off.status, await off.json()]).toEqual([409, { error: "not_enabled", code: "NOT_ENABLED" }]);
    expect(startMock).not.toHaveBeenCalled();

    enabledMock.mockResolvedValue(true);
    joinMock.mockReturnValue(null);
    expect((await POST(post(VALID))).status).toBe(409);
  });

  it("refuses a client it does not know", async () => {
    clientMock.mockResolvedValue(NextResponse.json({ error: "Unknown client", code: "UNKNOWN_CLIENT" }, { status: 400 }));
    const response = await POST(post(VALID));
    expect([response.status, (await response.json()).code]).toEqual([400, "UNKNOWN_CLIENT"]);
    expect(startMock).not.toHaveBeenCalled();
  });

  it("caps how often a family can ring", async () => {
    rateLimitMock.mockResolvedValue({ allowed: false });
    expect((await POST(post(VALID))).status).toBe(429);
    expect(startMock).not.toHaveBeenCalled();
  });

  it("passes the service's refusals on by their code", async () => {
    for (const [code, status] of [["busy", 409], ["not_reachable", 409]] as const) {
      startMock.mockRejectedValue(new CallError(code));
      const response = await POST(post(VALID));
      expect([response.status, await response.json()]).toEqual([status, { error: code, code: code.toUpperCase() }]);
    }
  });

  it("keeps anything unexpected to itself", async () => {
    startMock.mockRejectedValue(new Error("connection lost"));
    expect((await POST(post(VALID))).status).toBe(500);
  });
});
