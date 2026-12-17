import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Agent bearers (the dodi CLI) are default-deny: a route that doesn't name an
 * agent scope refuses them, a route that does checks the scope against the
 * device row on every request, and a revoked or expired agent is a 401.
 */

const { getActiveDeviceClientMock, getSessionMock, resolveActiveMembershipMock } =
  vi.hoisted(() => ({
    getActiveDeviceClientMock: vi.fn(),
    getSessionMock: vi.fn(),
    resolveActiveMembershipMock: vi.fn(),
  }));

vi.mock("@/services/authorized-clients", () => ({
  getActiveDeviceClient: getActiveDeviceClientMock,
}));
vi.mock("@/services/account-members", () => ({
  resolveActiveMembership: resolveActiveMembershipMock,
}));
vi.mock("./auth", () => ({ auth: { api: { getSession: getSessionMock } } }));
vi.mock("./db", () => ({
  serviceDb: { role: "service" },
  scopedDb: (accountId: string, userId: string | null = null) => ({
    role: "scoped",
    accountId,
    userId,
  }),
}));

import { issueDeviceBearer } from "./device-token";
import {
  AuthError,
  ForbiddenError,
  requireAuth,
  resolveAuth,
} from "./resolve-auth";

function requestWith(token: string): Request {
  return new Request("https://platform.test/api/x", {
    headers: { authorization: `Bearer ${token}` },
  });
}

beforeAll(() => {
  process.env.DEVICE_TOKEN_SECRET = "test-secret-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";
});

beforeEach(() => {
  getActiveDeviceClientMock.mockReset();
  getSessionMock.mockReset();
  resolveActiveMembershipMock.mockReset();
});

describe("resolveAuth for agents", () => {
  const agentToken = () => issueDeviceBearer("acc-1", "dev-1", "agent");

  it("refuses an agent on a route that doesn't opt in", async () => {
    getActiveDeviceClientMock.mockResolvedValue({
      id: "d",
      scopes: ["games"],
      name: "x",
    });
    await expect(resolveAuth(requestWith(agentToken()))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("refuses an agent missing the route's scope", async () => {
    getActiveDeviceClientMock.mockResolvedValue({
      id: "d",
      scopes: ["games"],
      name: "x",
    });
    await expect(
      resolveAuth(requestWith(agentToken()), { agentScope: "kids:memory" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("admits an agent holding the scope, as the account with RLS", async () => {
    getActiveDeviceClientMock.mockResolvedValue({
      id: "d",
      scopes: ["games"],
      name: "x",
    });
    const auth = await resolveAuth(requestWith(agentToken()), {
      agentScope: "games",
    });
    expect(auth.via).toBe("agent");
    expect(auth.accountId).toBe("acc-1");
    expect(auth.deviceId).toBe("dev-1");
    expect(auth.db).toEqual({ role: "scoped", accountId: "acc-1", userId: null });
    expect([...auth.scopes!]).toEqual(["games"]);
  });

  it("is a 401 once the agent is revoked or expired", async () => {
    getActiveDeviceClientMock.mockResolvedValue(null);
    const res = await requireAuth(requestWith(agentToken()), {
      agentScope: "any",
    });
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(401);
  });

  it("answers a 403 from requireAuth for a refused route", async () => {
    getActiveDeviceClientMock.mockResolvedValue({
      id: "d",
      scopes: [],
      name: "x",
    });
    const res = await requireAuth(requestWith(agentToken()));
    expect((res as Response).status).toBe(403);
  });

  it("leaves users unscoped", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "acc-2" },
      session: { id: "sess-2" },
    });
    resolveActiveMembershipMock.mockResolvedValue({
      accountId: "acc-2",
      role: "owner",
    });
    const user = await resolveAuth(requestWith("session-token"));
    expect(user.via).toBe("user");
    expect(user.scopes).toBeNull();
    expect(user.sessionId).toBe("sess-2");
    expect(getActiveDeviceClientMock).not.toHaveBeenCalled();
  });

  it("is still an AuthError without a token", async () => {
    await expect(
      resolveAuth(new Request("https://platform.test/")),
    ).rejects.toBeInstanceOf(AuthError);
  });
});

describe("resolveAuth for dodi devices", () => {
  const row = (...kid_ids: string[]) => ({ id: "d", scopes: [], name: "x", kid_ids });
  const token = (kind: "robot" | "explorer") => issueDeviceBearer("acc-1", "dev-1", kind);

  it("checks the device's row on every request and stays inside the family's rows (RLS)", async () => {
    getActiveDeviceClientMock.mockResolvedValue(row("mia"));
    const robot = await resolveAuth(requestWith(token("robot")), { device: "any" });
    expect(getActiveDeviceClientMock).toHaveBeenCalledWith({ role: "service" }, "acc-1", "dev-1", "robot");
    expect(robot).toMatchObject({ via: "robot", scopes: null, deviceId: "dev-1", kidIds: ["mia"] });
    expect(robot.db).toMatchObject({ role: "scoped", accountId: "acc-1" });
  });

  it("is refused by every route that does not let devices in", async () => {
    getActiveDeviceClientMock.mockResolvedValue(row("mia"));
    for (const kind of ["robot", "explorer"] as const) {
      for (const options of [{}, { agentScope: "any" }, { roles: ["owner"] }, { memberScope: "any" }] as const) {
        const res = await requireAuth(requestWith(token(kind)), options);
        expect((res as Response).status).toBe(403);
      }
    }
  });

  it("reaches only the kids it was allowed", async () => {
    getActiveDeviceClientMock.mockResolvedValue(row("mia", "ben"));
    const reach = (kidId: string) => resolveAuth(requestWith(token("explorer")), { device: { kidId } });
    await expect(reach("ben")).resolves.toMatchObject({ via: "explorer" });
    await expect(reach("zoe")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps the robot's routes closed to explorers", async () => {
    getActiveDeviceClientMock.mockResolvedValue(row("mia"));
    await expect(resolveAuth(requestWith(token("explorer")), { device: "robot" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resolveAuth(requestWith(token("robot")), { device: "robot" })).resolves.toMatchObject({ via: "robot" });
  });

  it("is a 401 on the very next request after the device was removed", async () => {
    getActiveDeviceClientMock.mockResolvedValue(null);
    const res = await requireAuth(requestWith(token("explorer")), { device: "any" });
    expect((res as Response).status).toBe(401);
    expect(await (res as Response).json()).toMatchObject({ code: "DEVICE_UNPAIRED" });
  });
});

describe("resolveAuth for people", () => {
  it("acts as the family the session's membership resolves to", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { id: "sess-1" },
    });
    resolveActiveMembershipMock.mockResolvedValue({
      accountId: "family-1",
      role: "co_parent",
    });
    const auth = await resolveAuth(requestWith("session-token"));
    expect(resolveActiveMembershipMock).toHaveBeenCalledWith(
      { role: "service" },
      "user-1",
      "sess-1",
    );
    expect(auth.accountId).toBe("family-1");
    expect(auth.userId).toBe("user-1");
    expect(auth.role).toBe("co_parent");
    expect(auth.db).toEqual({
      role: "scoped",
      accountId: "family-1",
      userId: "user-1",
    });
  });

  it("is a 403 for a login that belongs to no family", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { id: "sess-1" },
    });
    resolveActiveMembershipMock.mockResolvedValue(null);
    const res = await requireAuth(requestWith("session-token"));
    expect((res as Response).status).toBe(403);
  });

  it("is a 401 for an unknown session, before any membership lookup", async () => {
    getSessionMock.mockResolvedValue(null);
    const res = await requireAuth(requestWith("session-token"));
    expect((res as Response).status).toBe(401);
    expect(resolveActiveMembershipMock).not.toHaveBeenCalled();
  });
});

describe("resolveAuth for scoped family members", () => {
  function asMember(scopes: string[]) {
    getSessionMock.mockResolvedValue({ user: { id: "user-3" }, session: { id: "sess-3" } });
    resolveActiveMembershipMock.mockResolvedValue({ accountId: "family-1", role: "member", scopes });
  }

  it("refuses a member on a route that doesn't open to members", async () => {
    asMember(["games"]);
    const res = await requireAuth(requestWith("session-token"));
    expect((res as Response).status).toBe(403);
  });

  it("applies a route's concrete agent scope to members too", async () => {
    asMember(["games"]);
    const auth = await resolveAuth(requestWith("session-token"), { agentScope: "games" });
    expect(auth.role).toBe("member");
    expect([...auth.scopes!]).toEqual(["games"]);
    await expect(
      resolveAuth(requestWith("session-token"), { agentScope: "kids:memory" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps agent plumbing (agentScope any) closed, opens memberScope any", async () => {
    asMember(["games"]);
    await expect(
      resolveAuth(requestWith("session-token"), { agentScope: "any" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const auth = await resolveAuth(requestWith("session-token"), { memberScope: "any" });
    expect(auth.accountId).toBe("family-1");
  });

  it("never lets a member through a role-restricted route", async () => {
    asMember(["games"]);
    await expect(
      resolveAuth(requestWith("session-token"), { roles: ["owner", "co_parent"], memberScope: "any" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("leaves owners and co-parents unscoped", async () => {
    getSessionMock.mockResolvedValue({ user: { id: "user-2" }, session: { id: "sess-2" } });
    resolveActiveMembershipMock.mockResolvedValue({ accountId: "family-1", role: "co_parent", scopes: [] });
    const auth = await resolveAuth(requestWith("session-token"));
    expect(auth.scopes).toBeNull();
  });
});
