/**
 * GET  /api/vault/data-keys: the family's data keys (sealed under its vault
 *      key) and whether clients should create missing ones.
 * POST /api/vault/data-keys: store a kid's or persona's new key, or replace its
 *      current one.
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { NewDataKeySchema, SubjectSchema, dataKeyErrorResponse } from "@/lib/data-key-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth, type AuthContext } from "@/lib/resolve-auth";
import {
  DataKeyError,
  areDataKeysEnabled,
  createDataKey,
  listDataKeys,
  listDataKeysForKids,
} from "@/services/data-keys";

/**
 * Agents and scoped members open kids' data only where a scope hands it to
 * them, and never personas, so they get no keys beyond that either.
 */
function readableKinds(auth: AuthContext): Array<"kid" | "persona"> {
  if (auth.via !== "agent" && auth.role !== "member") return ["kid", "persona"];
  const hasKidScope = auth.scopes?.has("kids:basic") || auth.scopes?.has("kids:memory");
  return hasKidScope ? ["kid"] : [];
}

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { agentScope: "any", memberScope: "any", device: "globe" });
  if (auth instanceof Response) return auth;
  try {
    const [keys, isEnabled] = await Promise.all([
      auth.kidIds
        ? listDataKeysForKids(auth.db, auth.accountId, auth.kidIds)
        : listDataKeys(auth.db, auth.accountId, { kinds: readableKinds(auth) }),
      areDataKeysEnabled(serviceDb),
    ]);
    return NextResponse.json({ keys, is_enabled: isEnabled });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load the keys", "api/vault/data-keys#GET", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}

const CreateSchema = NewDataKeySchema.extend({
  ...SubjectSchema.shape,
  /** The current key this one replaces; absent = the subject has none yet. */
  replaces: z.string().max(60).optional(),
});

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  if (auth.via !== "user") {
    return NextResponse.json({ error: "Only a person's login can do this" }, { status: 403 });
  }
  const parsed = CreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { kind, subject_id, replaces, ...key } = parsed.data;
  try {
    if (!(await areDataKeysEnabled(serviceDb))) {
      return NextResponse.json({ error: "not_enabled", code: "NOT_ENABLED" }, { status: 409 });
    }
    await createDataKey(auth.db, auth.accountId, kind, subject_id, key, replaces);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof DataKeyError) return dataKeyErrorResponse(error);
    return serverErrorResponse(error, "Failed to store the key", "api/vault/data-keys#POST", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
