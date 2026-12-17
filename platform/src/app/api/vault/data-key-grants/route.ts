/**
 * GET  /api/vault/data-key-grants: which kids' devices miss the key of a
 *      persona their companions use.
 * POST /api/vault/data-key-grants: store one (a persona's key sealed under the kid's).
 */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { DataKeyIdSchema, SealedKeySchema, dataKeyErrorResponse } from "@/lib/data-key-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DataKeyError, listMissingGrants, putDataKeyGrant } from "@/services/data-keys";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json({ missing: await listMissingGrants(auth.db, auth.accountId) });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load grants", "api/vault/data-key-grants#GET", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}

const GrantSchema = z.object({
  key_id: DataKeyIdSchema,
  kid_id: z.string().uuid(),
  key_enc: SealedKeySchema,
});

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  if (auth.via !== "user") {
    return NextResponse.json({ error: "Only a person's login can do this" }, { status: 403 });
  }
  const parsed = GrantSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    await putDataKeyGrant(auth.db, auth.accountId, parsed.data);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof DataKeyError) return dataKeyErrorResponse(error);
    return serverErrorResponse(error, "Failed to store the grant", "api/vault/data-key-grants#POST", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
