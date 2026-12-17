/** PUT /api/authorized-clients/[id]/kid-key: hand an explorer its kid's new key. */
import { NextResponse } from "next/server";

import { KeyDeliverySchema, deviceSetupErrorResponse, validationError } from "@/lib/device-setup-api";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DeviceSetupError, setExplorerKey } from "@/services/device-setups";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PUT(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  const parsed = KeyDeliverySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(parsed.error.issues);
  try {
    await setExplorerKey(auth.db, auth.accountId, id, parsed.data);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DeviceSetupError) return deviceSetupErrorResponse(error);
    return serverErrorResponse(error, "Failed to save", "api/authorized-clients/[id]/kid-key#PUT", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
