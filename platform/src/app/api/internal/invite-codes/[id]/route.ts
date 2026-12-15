import { NextResponse } from "next/server";

import { UUID, validationFailed } from "@/lib/asset-publication-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { isInternalAuthorized } from "@/lib/internal-auth";
import { OpsInviteCodePatchSchema, updateOpsInviteCode } from "@/services/invite-codes";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Edit an invite code: (de)activate it, or change its credit, use limit or
 * note. A credit change applies to later sign-ups only (redemptions keep the
 * amount they were given). Codes are never deleted. Ops m2m only.
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  if (!isInternalAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  if (!UUID.safeParse(id).success) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = OpsInviteCodePatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationFailed(parsed.error.issues);
  try {
    const updated = await updateOpsInviteCode(serviceDb, id, parsed.data);
    if (!updated) return NextResponse.json({ error: "not_found" }, { status: 404 });
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "info",
        scope: "api/internal/invite-codes/[id]#PATCH",
        event: "invite_code_updated",
        inviteCodeId: id,
        fields: Object.keys(parsed.data),
        actor: request.headers.get("x-ops-actor"),
      }),
    );
    return NextResponse.json(updated);
  } catch (error) {
    return serverErrorResponse(
      error,
      "Failed to update invite code",
      "api/internal/invite-codes/[id]#PATCH",
      {},
    );
  }
}
