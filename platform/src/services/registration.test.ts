import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, type TestDatabase } from "@/test-support/pglite-db";

import {
  checkInviteGate,
  getInviteCreditGrant,
  getRegistrationMode,
  isInviteCodeActive,
} from "./registration";

describe("getRegistrationMode", () => {
  const original = process.env.REGISTRATION_MODE;
  afterEach(() => {
    if (original === undefined) delete process.env.REGISTRATION_MODE;
    else process.env.REGISTRATION_MODE = original;
  });

  it("defaults to open when unset", () => {
    delete process.env.REGISTRATION_MODE;
    expect(getRegistrationMode()).toBe("open");
  });

  it("defaults to open for invalid values", () => {
    process.env.REGISTRATION_MODE = "banana";
    expect(getRegistrationMode()).toBe("open");
  });

  it.each(["open", "invite", "closed"] as const)("accepts %s", (mode) => {
    process.env.REGISTRATION_MODE = mode;
    expect(getRegistrationMode()).toBe(mode);
  });

  it("is case-insensitive and trims whitespace", () => {
    process.env.REGISTRATION_MODE = "  INVITE ";
    expect(getRegistrationMode()).toBe("invite");
  });
});

describe("isInviteCodeActive", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDb();
    await t.serviceDb
      .insertInto("invite_codes")
      .values([
        { code: "FRIENDS-2026", is_active: true, note: "active" },
        { code: "OLD-CODE", is_active: false, note: "retired" },
        { code: "ONE-SHOT", is_active: true, max_uses: 1, note: "single use" },
      ])
      .execute();
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  it("returns false for blank codes without touching the db", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "   ")).toBe(false);
  });

  it("matches an active code case-insensitively, trimming whitespace", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "  friends-2026 ")).toBe(true);
    expect(await isInviteCodeActive(t.serviceDb, "FRIENDS-2026")).toBe(true);
  });

  it("returns false for an inactive code", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "OLD-CODE")).toBe(false);
  });

  it("returns false for an unknown code", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "NOPE")).toBe(false);
  });

  it("does not treat wildcard characters as a pattern", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "%")).toBe(false);
    expect(await isInviteCodeActive(t.serviceDb, "FRIENDS-____")).toBe(false);
  });

  it("returns false once max_uses is reached", async () => {
    expect(await isInviteCodeActive(t.serviceDb, "ONE-SHOT")).toBe(true);
    await t.createAccount("one-shot@example.com", { inviteCode: "one-shot" });
    expect(await isInviteCodeActive(t.serviceDb, "ONE-SHOT")).toBe(false);
  });
});

describe("checkInviteGate", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDb();
    await t.serviceDb
      .insertInto("invite_codes")
      .values([
        { code: "GATE-OK", is_active: true },
        { code: "GATE-OFF", is_active: false },
      ])
      .execute();
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  it("refuses everything when closed", async () => {
    expect(await checkInviteGate(t.serviceDb, "closed", "GATE-OK")).toMatchObject({
      ok: false,
      code: "REGISTRATION_CLOSED",
    });
  });

  it("requires a valid code in invite mode", async () => {
    expect(await checkInviteGate(t.serviceDb, "invite", null)).toMatchObject({
      ok: false,
      code: "INVITE_CODE_REQUIRED",
    });
    expect(await checkInviteGate(t.serviceDb, "invite", "GATE-OFF")).toMatchObject({
      ok: false,
      code: "INVITE_CODE_INVALID",
    });
    expect(await checkInviteGate(t.serviceDb, "invite", " gate-ok ")).toEqual({
      ok: true,
      inviteCode: "gate-ok",
    });
  });

  it("admits open sign-ups without a code", async () => {
    expect(await checkInviteGate(t.serviceDb, "open", null)).toEqual({ ok: true, inviteCode: null });
    expect(await checkInviteGate(t.serviceDb, "open", "  ")).toEqual({ ok: true, inviteCode: null });
  });

  it("keeps a valid code in open mode so the sign-up redeems it", async () => {
    expect(await checkInviteGate(t.serviceDb, "open", "GATE-OK")).toEqual({
      ok: true,
      inviteCode: "GATE-OK",
    });
  });

  it("rejects an invalid code in open mode instead of dropping it", async () => {
    expect(await checkInviteGate(t.serviceDb, "open", "GATE-OFF")).toMatchObject({
      ok: false,
      code: "INVITE_CODE_INVALID",
    });
  });
});

describe("getInviteCreditGrant", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDb();
    await t.serviceDb
      .insertInto("invite_codes")
      .values([
        { code: "CREDIT-5", dodi_ai_credit_cents: 500 },
        { code: "PLAIN", dodi_ai_credit_cents: null },
      ])
      .execute();
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  it("is null for an account without a redemption", async () => {
    const accountId = await t.createAccount("no-code@example.com");
    expect(await getInviteCreditGrant(t.serviceDb, accountId)).toBeNull();
  });

  it("is null for a code without credit", async () => {
    const accountId = await t.createAccount("plain@example.com", { inviteCode: "PLAIN" });
    expect(await getInviteCreditGrant(t.serviceDb, accountId)).toBeNull();
  });

  it("reports the redemption and the amount snapshotted at redemption", async () => {
    const accountId = await t.createAccount("credit@example.com", { inviteCode: "credit-5" });
    // Editing the code later never changes a grant already given.
    await t.serviceDb
      .updateTable("invite_codes")
      .set({ dodi_ai_credit_cents: 9000 })
      .where("code", "=", "CREDIT-5")
      .execute();
    const redemption = await t.serviceDb
      .selectFrom("invite_code_redemptions")
      .select("id")
      .where("account_id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(await getInviteCreditGrant(t.serviceDb, accountId)).toEqual({
      redemptionId: redemption.id,
      amountCents: 500,
    });
  });
});
