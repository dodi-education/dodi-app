import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { NewDataKeySchema } from "@/lib/data-key-api";
import { logServerError, serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getAccount } from "@/services/accounts";
import { shareSystemGamesWithKid } from "@/services/games";
import { createKid, listKids, listKidsForAgent } from "@/services/kids";
import { generateSocialId } from "@dodi/crypto/social-id";

const CreateKidSchema = z.object({
  // Client-drawn, because the kid's key is bound to it. Both come together.
  id: z.string().uuid().optional(),
  data_key: NewDataKeySchema.optional(),
  // display_name + birthdate arrive as client-encrypted ciphertext (opaque strings).
  display_name: z.string().min(1).max(2000),
  birthdate: z.string().max(2000).optional(),
  language: z.string().min(2).max(5).optional(),
});

export async function GET(request: Request): Promise<NextResponse> {
  // Agents and scoped members get a projection (ids, plus sealed
  // name/birthdate with kids:basic, memory with kids:memory).
  // A dodi device gets the kids it was allowed.
  const auth = await requireAuth(request, { agentScope: "any", memberScope: "any", device: "any" });
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  try {
    if (auth.via === "agent" || auth.role === "member") {
      const includeBasic = auth.scopes?.has("kids:basic") ?? false;
      const includeMemory = auth.scopes?.has("kids:memory") ?? false;
      return NextResponse.json(
        await listKidsForAgent(db, accountId, { includeBasic, includeMemory }),
      );
    }
    const kids = await listKids(db, accountId);
    const { kidIds } = auth;
    return NextResponse.json(kidIds ? kids.filter((kid) => kidIds.includes(kid.id)) : kids);
  } catch (error) {
    return serverErrorResponse(error, "Failed to fetch kids", "api/kids#GET", {
      accountId,
      expose: false,
    });
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  const body: unknown = await request.json();
  const result = CreateKidSchema.safeParse(body);

  if (!result.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: result.error.issues },
      { status: 400 },
    );
  }

  // Entitlement gate: cap kid profiles at the account's copied max_kids.
  // max_kids NULL = unlimited (every plan today), so only enforce a numeric cap.
  const account = await getAccount(db, accountId);
  const existingKids = await listKids(db, accountId);
  if (
    account &&
    account.max_kids != null &&
    existingKids.length >= account.max_kids
  ) {
    return NextResponse.json(
      { error: "kid_limit_reached", limit: account.max_kids },
      { status: 409 },
    );
  }

  // social_id is a random public handle assigned server-side. Collisions are
  // astronomically unlikely; retry a few times to be safe.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const kid = await createKid(
        db,
        {
          ...(result.data.id ? { id: result.data.id } : {}),
          account_id: accountId,
          display_name: result.data.display_name,
          social_id: generateSocialId(),
          birthdate: result.data.birthdate ?? null,
          language: result.data.language,
        },
        result.data.data_key,
      );
      // Default-on: the dodi-published system games start shared with every
      // new kid; the parent removes the share in Discover like for any other
      // game. Best-effort — the profile exists either way.
      try {
        await shareSystemGamesWithKid(db, accountId, kid.id);
      } catch (error) {
        logServerError("api/kids#POST", error, { accountId });
      }
      return NextResponse.json(kid, { status: 201 });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to create kid";
      if (message.includes("duplicate")) continue;
      logServerError("api/kids#POST", error, { accountId, httpStatus: 500 });
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }
  logServerError(
    "api/kids#POST",
    new Error("Could not assign a unique handle, please try again"),
    { accountId, httpStatus: 500 },
  );
  return NextResponse.json(
    { error: "Could not assign a unique handle, please try again" },
    { status: 500 },
  );
}
