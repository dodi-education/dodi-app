import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import {
  OpsInviteCodeCreateSchema,
  OpsInviteCodePatchSchema,
  createOpsInviteCode,
  generateInviteCode,
  listOpsInviteCodes,
  updateOpsInviteCode,
} from "./invite-codes";

describe("invite codes (ops)", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDb();
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  it("generates DODI-XXXX-XXXX codes without look-alike characters", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateInviteCode()).toMatch(/^DODI-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }
  });

  it("creates a code with credit and counts its redemptions", async () => {
    const created = await createOpsInviteCode(t.serviceDb, {
      code: "FRIENDS-5",
      dodiAiCreditCents: 500,
      maxUses: 10,
      note: "friends",
    });
    expect(created).toMatchObject({
      kind: "created",
      inviteCode: { code: "FRIENDS-5", dodiAiCreditCents: 500, maxUses: 10, uses: 0, isActive: true },
    });

    await t.createAccount("friend@example.com", { inviteCode: "friends-5" });

    const { inviteCodes } = await listOpsInviteCodes(t.serviceDb);
    expect(inviteCodes.find((c) => c.code === "FRIENDS-5")?.uses).toBe(1);
  });

  it("generates a code when none is given", async () => {
    const created = await createOpsInviteCode(t.serviceDb, OpsInviteCodeCreateSchema.parse({}));
    expect(created.kind).toBe("created");
    if (created.kind === "created") {
      expect(created.inviteCode.code).toMatch(/^DODI-/);
      expect(created.inviteCode.dodiAiCreditCents).toBeNull();
    }
  });

  it("refuses a duplicate, case-insensitively", async () => {
    await createOpsInviteCode(t.serviceDb, OpsInviteCodeCreateSchema.parse({ code: "DUP-CODE" }));
    const again = await createOpsInviteCode(
      t.serviceDb,
      OpsInviteCodeCreateSchema.parse({ code: "dup-code" }),
    );
    expect(again).toEqual({ kind: "duplicate" });
  });

  it("edits a code and answers null for an unknown id", async () => {
    const created = await createOpsInviteCode(
      t.serviceDb,
      OpsInviteCodeCreateSchema.parse({ code: "EDIT-ME", dodiAiCreditCents: 200 }),
    );
    if (created.kind !== "created") throw new Error("not created");
    const updated = await updateOpsInviteCode(t.serviceDb, created.inviteCode.id, {
      isActive: false,
      dodiAiCreditCents: null,
    });
    expect(updated).toMatchObject({ isActive: false, dodiAiCreditCents: null });

    expect(
      await updateOpsInviteCode(t.serviceDb, "00000000-0000-4000-8000-000000000000", {
        isActive: true,
      }),
    ).toBeNull();
  });

  it("validates input", () => {
    expect(OpsInviteCodeCreateSchema.safeParse({ code: "has space" }).success).toBe(false);
    expect(OpsInviteCodeCreateSchema.safeParse({ dodiAiCreditCents: 0 }).success).toBe(false);
    expect(OpsInviteCodeCreateSchema.safeParse({ dodiAiCreditCents: 10_001 }).success).toBe(false);
    expect(OpsInviteCodePatchSchema.safeParse({}).success).toBe(false);
    expect(OpsInviteCodePatchSchema.safeParse({ isActive: false }).success).toBe(true);
  });
});
