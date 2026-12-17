/** PUT /api/authorized-clients/[id]/kids: which kids a robot may reach, besides the one it was set up for. */
import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { deviceSetupErrorResponse, validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DeviceSetupError, setDeviceKids } from "@/services/device-setups";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const KidsSchema = z.object({ kid_ids: z.array(z.string().uuid()).max(50) });

export async function PUT(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  const parsed = KidsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    await setDeviceKids(auth.db, auth.accountId, id, parsed.data.kid_ids);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DeviceSetupError) return deviceSetupErrorResponse(error);
    return serverErrorResponse(error, "Failed to save", "api/authorized-clients/[id]/kids#PUT", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
