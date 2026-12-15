import { sql } from "kysely";

import type { RegistrationMode } from "@dodi/types/database";

import type { Db } from "@/lib/db";

const MODES: readonly RegistrationMode[] = ["open", "invite", "closed"];

/**
 * The registration gate, from the REGISTRATION_MODE env var. Unset or invalid
 * values fall back to "open" (validate-with-fallback, mirroring logger.ts).
 * Read server-side only; the client learns the mode via /api/auth/registration-status.
 */
export function getRegistrationMode(): RegistrationMode {
  const raw = process.env.REGISTRATION_MODE?.trim().toLowerCase() ?? "";
  return (MODES as readonly string[]).includes(raw)
    ? (raw as RegistrationMode)
    : "open";
}

/**
 * Whether an active invite code with this value exists (case-insensitive).
 * Delegates to the is_invite_code_active SQL function so the lower(code) match
 * can't be turned into an ILIKE wildcard by user input. Requires the service db.
 */
export async function isInviteCodeActive(
  db: Db,
  code: string,
): Promise<boolean> {
  const trimmed = code.trim();
  if (!trimmed) return false;
  const { rows } = await sql<{ ok: boolean }>`
    select public.is_invite_code_active(${trimmed}) as ok
  `.execute(db);
  return rows[0]?.ok === true;
}

export type InviteGateResult =
  | { ok: true; inviteCode: string | null }
  | {
      ok: false;
      code: "REGISTRATION_CLOSED" | "INVITE_CODE_REQUIRED" | "INVITE_CODE_INVALID";
      message: string;
    };

const INVALID_CODE = {
  ok: false,
  code: "INVITE_CODE_INVALID",
  message: "That invite code is invalid or no longer active.",
} as const;

/**
 * The registration gate's mode/code decision. `closed` refuses, `invite`
 * requires an active code. In `open` a code is optional, but one that is
 * supplied (an invite link) must be active and is kept, so the sign-up
 * redeems it and receives the credit it carries. The returned `inviteCode`
 * is what lands in `auth_users.invite_code`. Requires the service db.
 */
export async function checkInviteGate(
  db: Db,
  mode: RegistrationMode,
  rawCode: string | null | undefined,
): Promise<InviteGateResult> {
  if (mode === "closed") {
    return {
      ok: false,
      code: "REGISTRATION_CLOSED",
      message: "Registration is currently closed.",
    };
  }
  const code = rawCode?.trim() ?? "";
  if (!code) {
    return mode === "invite"
      ? {
          ok: false,
          code: "INVITE_CODE_REQUIRED",
          message: "An invite code is required to register.",
        }
      : { ok: true, inviteCode: null };
  }
  if (!(await isInviteCodeActive(db, code))) return INVALID_CODE;
  return { ok: true, inviteCode: code };
}

export interface InviteCreditGrant {
  /** The redemption row: the commercial ledger books it once under this id. */
  redemptionId: string;
  /** dodi AI credit in EUR cents, as snapshotted when the code was redeemed. */
  amountCents: number;
}

/**
 * The dodi AI credit an account received by signing up with an invite code,
 * or null. The platform only reports it (GET /api/whoami); the ai service
 * books it into its ledger, idempotently per redemption.
 */
export async function getInviteCreditGrant(
  db: Db,
  accountId: string,
): Promise<InviteCreditGrant | null> {
  const row = await db
    .selectFrom("invite_code_redemptions")
    .select(["id", "dodi_ai_credit_cents"])
    .where("account_id", "=", accountId)
    .where("dodi_ai_credit_cents", "is not", null)
    .orderBy("redeemed_at", "asc")
    .limit(1)
    .executeTakeFirst();
  if (!row || row.dodi_ai_credit_cents === null) return null;
  return { redemptionId: row.id, amountCents: row.dodi_ai_credit_cents };
}
