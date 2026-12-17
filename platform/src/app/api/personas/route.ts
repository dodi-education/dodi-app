import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { NewDataKeySchema } from "@/lib/data-key-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getAccount } from "@/services/accounts";
import { createPersona, listPersonas } from "@/services/personas";

// Account personas are E2EE: `name` and `soul` arrive as opaque `enc:v1:`
// ciphertext, so these only bound the ciphertext (the client enforces the
// plaintext limits before sealing). The server never reads the plaintext.
const CreatePersonaSchema = z.object({
  // Client-drawn, because the persona's key is bound to it. Both come together.
  id: z.string().uuid().optional(),
  data_key: NewDataKeySchema.optional(),
  name: z.string().min(1).max(2000),
  soul: z.string().min(1).max(200000),
});

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  try {
    const personas = await listPersonas(db, accountId);
    return NextResponse.json(personas);
  } catch (error) {
    return serverErrorResponse(
      error,
      "Failed to fetch personas",
      "api/personas#GET",
      { accountId, expose: false },
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  const body: unknown = await request.json();
  const result = CreatePersonaSchema.safeParse(body);

  if (!result.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: result.error.issues },
      { status: 400 },
    );
  }

  // Entitlement gate: cap custom personas at the account's copied max_custom_personas
  // (listPersonas also returns the global default, which has a null account_id).
  const account = await getAccount(db, accountId);
  const personas = await listPersonas(db, accountId);
  const customCount = personas.filter((p) => p.account_id === accountId).length;
  if (account && customCount >= account.max_custom_personas) {
    return NextResponse.json(
      { error: "persona_limit_reached", limit: account.max_custom_personas },
      { status: 409 },
    );
  }

  try {
    const persona = await createPersona(
      db,
      {
        ...(result.data.id ? { id: result.data.id } : {}),
        account_id: accountId,
        name: result.data.name,
        soul: result.data.soul,
      },
      result.data.data_key,
    );
    return NextResponse.json(persona, { status: 201 });
  } catch (error) {
    return serverErrorResponse(
      error,
      "Failed to create persona",
      "api/personas#POST",
      { accountId },
    );
  }
}
