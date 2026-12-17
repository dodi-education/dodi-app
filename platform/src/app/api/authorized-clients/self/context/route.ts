import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { serviceDb } from "@/lib/db";
import { validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getDeviceContext } from "@/services/device-context";

const QuerySchema = z.object({
  /** Which child; by default the one the device was set up for. */
  kid: z.string().uuid().optional(),
  /** The child's local day, to get its conversation so far. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** The prompts version the device has. */
  prompts: z.string().max(40).optional(),
});

/** What a dodi device needs to start a conversation (see services/device-context). */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth(request, { device: "any" });
  if (auth instanceof Response) return auth;
  if (auth.via === "user" || auth.via === "agent") {
    return NextResponse.json({ error: "Only a dodi device has a context" }, { status: 400 });
  }
  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return validationError(parsed.error.issues);
  const kidIds = auth.kidIds ?? [];
  const kidId = parsed.data.kid ?? kidIds[0];
  if (!kidId || !kidIds.includes(kidId)) {
    return NextResponse.json({ error: "This device may not do that" }, { status: 403 });
  }
  try {
    const context = await getDeviceContext(auth.db, serviceDb, {
      accountId: auth.accountId,
      kidId,
      kind: auth.via,
      localDate: parsed.data.date ?? null,
      knownPromptsVersion: parsed.data.prompts ?? null,
    });
    return context
      ? NextResponse.json(context, { headers: { "Cache-Control": "no-store" } })
      : NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    return serverErrorResponse(error, "Failed to load the context", "api/authorized-clients/self/context#GET", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
