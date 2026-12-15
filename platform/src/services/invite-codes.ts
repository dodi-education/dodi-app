/**
 * Invite codes for the ops console: list, create, edit. Codes are plaintext
 * operational data with no RLS policy for members, so everything runs on the
 * service handle; the list is bounded by an explicit limit.
 *
 * A code may carry dodi AI credit (`dodi_ai_credit_cents`). Redemption
 * snapshots the amount (see redeem_invite_code), so editing a code only
 * affects sign-ups after the edit. Codes are never deleted: redemptions
 * cascade from them, and a redemption id is what the commercial ledger books
 * the grant under. Deactivate instead.
 */
import { randomInt } from "node:crypto";

import { sql } from "kysely";
import { z } from "zod/v4";

import type { Db } from "@/lib/db";

/** Hard ceiling on what one code may grant per sign-up: €100. */
export const MAX_INVITE_CREDIT_CENTS = 10_000;
/** The console lists every code; this only guards the query. */
const LIST_LIMIT = 500;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** `DODI-XXXX-XXXX` from an alphabet without look-alikes (no 0/O, 1/I). */
export function generateInviteCode(): string {
  const block = () =>
    Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  return `DODI-${block()}-${block()}`;
}

const CreditCents = z.number().int().min(1).max(MAX_INVITE_CREDIT_CENTS).nullable();
const MaxUses = z.number().int().min(1).max(100_000).nullable();
const Note = z.string().trim().max(200).nullable();

export const OpsInviteCodeCreateSchema = z.object({
  /** Omitted ⇒ generated. Letters, digits and dashes only (it travels in a URL). */
  code: z
    .string()
    .trim()
    .min(4)
    .max(64)
    .regex(/^[A-Za-z0-9-]+$/)
    .optional(),
  dodiAiCreditCents: CreditCents.default(null),
  maxUses: MaxUses.default(null),
  note: Note.default(null),
});
export type OpsInviteCodeCreate = z.infer<typeof OpsInviteCodeCreateSchema>;

export const OpsInviteCodePatchSchema = z
  .object({
    isActive: z.boolean().optional(),
    dodiAiCreditCents: CreditCents.optional(),
    maxUses: MaxUses.optional(),
    note: Note.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "Nothing to change",
  });
export type OpsInviteCodePatch = z.infer<typeof OpsInviteCodePatchSchema>;

// SYNC TOUCHPOINT: dodi-com/core/ops-contract/src/platform.ts (OpsInviteCodeRowSchema)
export interface OpsInviteCodeRow {
  id: string;
  code: string;
  isActive: boolean;
  maxUses: number | null;
  /** Redemptions so far. */
  uses: number;
  /** dodi AI credit a new sign-up receives, EUR cents; null = none. */
  dodiAiCreditCents: number | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpsInviteCodesResponse {
  inviteCodes: OpsInviteCodeRow[];
}

function selectRows(db: Db) {
  return db
    .selectFrom("invite_codes as c")
    .select([
      "c.id",
      "c.code",
      "c.is_active",
      "c.max_uses",
      "c.dodi_ai_credit_cents",
      "c.note",
      "c.created_at",
      "c.updated_at",
    ])
    .select(
      sql<number>`(
        select count(*)::int from public.invite_code_redemptions r
        where r.invite_code_id = c.id
      )`.as("uses"),
    );
}

type SelectedRow = Awaited<ReturnType<ReturnType<typeof selectRows>["executeTakeFirstOrThrow"]>>;

function toRow(row: SelectedRow): OpsInviteCodeRow {
  return {
    id: row.id,
    code: row.code,
    isActive: row.is_active,
    maxUses: row.max_uses,
    uses: Number(row.uses),
    dodiAiCreditCents: row.dodi_ai_credit_cents,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listOpsInviteCodes(db: Db): Promise<OpsInviteCodesResponse> {
  const rows = await selectRows(db)
    .orderBy("c.created_at", "desc")
    .orderBy("c.id", "desc")
    .limit(LIST_LIMIT)
    .execute();
  return { inviteCodes: rows.map(toRow) };
}

export type CreateInviteCodeOutcome =
  | { kind: "created"; inviteCode: OpsInviteCodeRow }
  | { kind: "duplicate" };

export async function createOpsInviteCode(
  db: Db,
  input: OpsInviteCodeCreate,
): Promise<CreateInviteCodeOutcome> {
  // invite_codes_code_lower_uniq: codes are unique case-insensitively.
  const inserted = await db
    .insertInto("invite_codes")
    .values({
      code: input.code ?? generateInviteCode(),
      dodi_ai_credit_cents: input.dodiAiCreditCents,
      max_uses: input.maxUses,
      note: input.note || null,
    })
    .onConflict((oc) => oc.expression(sql`lower(code)`).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!inserted) return { kind: "duplicate" };
  const row = await selectRows(db).where("c.id", "=", inserted.id).executeTakeFirstOrThrow();
  return { kind: "created", inviteCode: toRow(row) };
}

/** Apply an edit; null when the code does not exist. */
export async function updateOpsInviteCode(
  db: Db,
  id: string,
  patch: OpsInviteCodePatch,
): Promise<OpsInviteCodeRow | null> {
  const updated = await db
    .updateTable("invite_codes")
    .set({
      ...(patch.isActive !== undefined ? { is_active: patch.isActive } : {}),
      ...(patch.dodiAiCreditCents !== undefined
        ? { dodi_ai_credit_cents: patch.dodiAiCreditCents }
        : {}),
      ...(patch.maxUses !== undefined ? { max_uses: patch.maxUses } : {}),
      ...(patch.note !== undefined ? { note: patch.note || null } : {}),
      updated_at: sql<string>`now()`,
    })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirst();
  if (!updated) return null;
  const row = await selectRows(db).where("c.id", "=", id).executeTakeFirstOrThrow();
  return toRow(row);
}
