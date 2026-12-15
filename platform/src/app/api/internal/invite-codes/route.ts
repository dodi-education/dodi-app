import { NextResponse } from "next/server";

import { validationFailed } from "@/lib/asset-publication-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { isInternalAuthorized } from "@/lib/internal-auth";
import {
  OpsInviteCodeCreateSchema,
  createOpsInviteCode,
  listOpsInviteCodes,
} from "@/services/invite-codes";

/**
 * Invite codes for the ops console. GET lists every code with its redemption
 * count, POST creates one (generated when `code` is omitted; 409 when the
 * code exists, case-insensitively). A code may carry dodi AI credit for each
 * sign-up through it. Ops m2m only.
 */
export async function GET(request: Request): Promise<NextResponse> {
  if (!isInternalAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await listOpsInviteCodes(serviceDb));
  } catch (error) {
    return serverErrorResponse(error, "Failed to list invite codes", "api/internal/invite-codes#GET", {});
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isInternalAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = OpsInviteCodeCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationFailed(parsed.error.issues);
  try {
    const outcome = await createOpsInviteCode(serviceDb, parsed.data);
    if (outcome.kind === "duplicate") {
      return NextResponse.json({ error: "duplicate" }, { status: 409 });
    }
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "info",
        scope: "api/internal/invite-codes#POST",
        event: "invite_code_created",
        inviteCodeId: outcome.inviteCode.id,
        dodiAiCreditCents: outcome.inviteCode.dodiAiCreditCents,
        actor: request.headers.get("x-ops-actor"),
      }),
    );
    return NextResponse.json(outcome.inviteCode, { status: 201 });
  } catch (error) {
    return serverErrorResponse(error, "Failed to create invite code", "api/internal/invite-codes#POST", {});
  }
}
