import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/whoami: ai.dodi.app introspects parent bearers here. For a person
 * it also reports the invite-code dodi AI credit grant (booked by ai, once per
 * redemption); devices never carry one.
 */

const { resolveMock, grantMock } = vi.hoisted(() => ({
  resolveMock: vi.fn(),
  grantMock: vi.fn(),
}));

vi.mock("@/lib/resolve-auth", () => ({
  resolveAuth: resolveMock,
  unauthorizedResponse: vi.fn(() => null),
}));
vi.mock("@/lib/db", () => ({ serviceDb: { kind: "service" } }));
vi.mock("@/lib/error-logs", () => ({
  serverErrorResponse: vi.fn(
    () => new Response(JSON.stringify({ error: "server" }), { status: 500 }),
  ),
}));
vi.mock("@/services/registration", () => ({ getInviteCreditGrant: grantMock }));

import { GET } from "./route";

const request = () => new Request("https://platform.test/api/whoami");

describe("GET /api/whoami", () => {
  beforeEach(() => {
    resolveMock.mockReset();
    grantMock.mockReset();
  });

  it("reports a person's invite credit grant", async () => {
    resolveMock.mockResolvedValue({ accountId: "acc-1", via: "user", userId: "u-1", role: "owner" });
    grantMock.mockResolvedValue({ redemptionId: "r-1", amountCents: 500 });

    const res = await GET(request());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      accountId: "acc-1",
      via: "user",
      scopes: null,
      userId: "u-1",
      role: "owner",
      inviteCreditGrant: { redemptionId: "r-1", amountCents: 500 },
    });
    expect(grantMock).toHaveBeenCalledWith({ kind: "service" }, "acc-1");
  });

  it("answers null when the account has no grant", async () => {
    resolveMock.mockResolvedValue({ accountId: "acc-1", via: "user", userId: "u-1", role: "owner" });
    grantMock.mockResolvedValue(null);

    const body = await (await GET(request())).json();

    expect(body.inviteCreditGrant).toBeNull();
  });

  it("never looks up a grant for a device bearer", async () => {
    resolveMock.mockResolvedValue({ accountId: "acc-1", via: "device", scopes: new Set(["studio"]) });

    const body = await (await GET(request())).json();

    expect(body.inviteCreditGrant).toBeNull();
    expect(grantMock).not.toHaveBeenCalled();
  });
});
