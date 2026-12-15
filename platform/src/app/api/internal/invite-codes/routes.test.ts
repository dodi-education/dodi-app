import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ serviceDb: {} }));
vi.mock("@/services/invite-codes", async (importOriginal) => {
  // Keep the real schemas: their validation is part of the door.
  const actual = await importOriginal<typeof import("@/services/invite-codes")>();
  return {
    ...actual,
    listOpsInviteCodes: vi.fn(),
    createOpsInviteCode: vi.fn(),
    updateOpsInviteCode: vi.fn(),
  };
});

import {
  createOpsInviteCode,
  listOpsInviteCodes,
  updateOpsInviteCode,
} from "@/services/invite-codes";

import { PATCH } from "./[id]/route";
import { GET, POST } from "./route";

/** The ops console's invite-code routes: auth gate, validation, status mapping. */

const ID = "0d15c0de-0000-4000-8000-000000000001";
const ROW = { id: ID, code: "DODI-ABCD-EFGH", dodiAiCreditCents: 500 };

function request(
  options: { method?: string; body?: unknown; secret?: string | null } = {},
): Request {
  const { method = "GET", body, secret = "right" } = options;
  return new Request("https://platform.dodi.app/api/internal/invite-codes", {
    method,
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-ops-secret": secret } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const context = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPS_SECRET = "right";
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.mocked(listOpsInviteCodes).mockResolvedValue({ inviteCodes: [] });
  vi.mocked(createOpsInviteCode).mockResolvedValue({ kind: "created", inviteCode: ROW as never });
  vi.mocked(updateOpsInviteCode).mockResolvedValue(ROW as never);
});

describe("the invite-code routes", () => {
  it("refuse a caller without the ops secret", async () => {
    expect((await GET(request({ secret: null }))).status).toBe(401);
    expect((await POST(request({ method: "POST", body: {}, secret: "wrong" }))).status).toBe(401);
    expect(
      (await PATCH(request({ method: "PATCH", body: { isActive: false }, secret: null }), context()))
        .status,
    ).toBe(401);
    expect(createOpsInviteCode).not.toHaveBeenCalled();
    expect(updateOpsInviteCode).not.toHaveBeenCalled();
  });

  it("list the codes", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inviteCodes: [] });
  });

  it("create a code with credit (201) and map a duplicate to 409", async () => {
    const created = await POST(request({ method: "POST", body: { dodiAiCreditCents: 500 } }));
    expect(created.status).toBe(201);
    expect(createOpsInviteCode).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ dodiAiCreditCents: 500 }),
    );

    vi.mocked(createOpsInviteCode).mockResolvedValue({ kind: "duplicate" });
    expect((await POST(request({ method: "POST", body: { code: "TAKEN" } }))).status).toBe(409);
  });

  it("refuse invalid input without touching the service", async () => {
    expect((await POST(request({ method: "POST", body: { dodiAiCreditCents: -1 } }))).status).toBe(
      400,
    );
    expect((await PATCH(request({ method: "PATCH", body: {} }), context())).status).toBe(400);
    expect(createOpsInviteCode).not.toHaveBeenCalled();
    expect(updateOpsInviteCode).not.toHaveBeenCalled();
  });

  it("edit a code, 404 for a bad or unknown id", async () => {
    const ok = await PATCH(request({ method: "PATCH", body: { isActive: false } }), context());
    expect(ok.status).toBe(200);
    expect(updateOpsInviteCode).toHaveBeenCalledWith({}, ID, { isActive: false });

    expect(
      (await PATCH(request({ method: "PATCH", body: { isActive: false } }), context("nope"))).status,
    ).toBe(404);
    vi.mocked(updateOpsInviteCode).mockResolvedValue(null);
    expect(
      (await PATCH(request({ method: "PATCH", body: { isActive: false } }), context())).status,
    ).toBe(404);
  });
});
