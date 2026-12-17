/**
 * Move a kid's or persona's existing values under its current key (see
 * services/key-conversion). The client opens and re-seals; the server hands
 * out ciphertext and swaps it.
 *
 * GET  ?kind=&subject_id=&cursor=  the next values sealed under anything else
 * POST { kind, subject_id, values } their re-sealed versions
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { SubjectSchema } from "@/lib/data-key-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth, type AuthContext } from "@/lib/resolve-auth";
import { listDataKeys } from "@/services/data-keys";
import { nextValuesToReseal, storeResealedValues } from "@/services/key-conversion";

async function requireParent(request: Request): Promise<AuthContext | NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  if (auth.via !== "user") {
    return NextResponse.json({ error: "Only a person's login can do this" }, { status: 403 });
  }
  return auth;
}

const QuerySchema = SubjectSchema.extend({ cursor: z.string().max(60).optional() });

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireParent(request);
  if (auth instanceof Response) return auth;
  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { kind, subject_id, cursor } = parsed.data;
  try {
    const current = (await listDataKeys(auth.db, auth.accountId, { kinds: [kind] })).find(
      (k) => k.subject_id === subject_id && k.is_current,
    );
    if (!current) return NextResponse.json({ error: "no_key", code: "NO_KEY" }, { status: 409 });
    const batch = await nextValuesToReseal(serviceDb, {
      accountId: auth.accountId,
      kind,
      subjectId: subject_id,
      keyId: current.id,
      cursor,
    });
    return NextResponse.json({ key_id: current.id, ...batch });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load values", "api/vault/reseal#GET", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}

const StoreSchema = SubjectSchema.extend({
  values: z
    .array(
      z.object({
        column: z.string().max(60),
        id: z.string().uuid(),
        previous_sha256: z.string().regex(/^[0-9a-f]{64}$/),
        value: z.string().startsWith("enc:v1:").max(2_500_000),
      }),
    )
    .min(1)
    .max(200),
});

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireParent(request);
  if (auth instanceof Response) return auth;
  const parsed = StoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { kind, subject_id, values } = parsed.data;
  try {
    return NextResponse.json(
      await storeResealedValues(serviceDb, {
        accountId: auth.accountId,
        kind,
        subjectId: subject_id,
        values,
      }),
    );
  } catch (error) {
    return serverErrorResponse(error, "Failed to store values", "api/vault/reseal#POST", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
