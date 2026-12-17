/** DELETE /api/vault/data-keys/[id]: drop a replaced key that nothing is sealed under any more. */
import { NextResponse } from "next/server";

import { dataKeyErrorResponse } from "@/lib/data-key-api";
import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { DataKeyError, deleteReplacedDataKey } from "@/services/data-keys";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { roles: ["owner", "co_parent"] });
  if (auth instanceof Response) return auth;
  if (auth.via !== "user") {
    return NextResponse.json({ error: "Only a person's login can do this" }, { status: 403 });
  }
  try {
    await deleteReplacedDataKey(serviceDb, auth.accountId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DataKeyError) return dataKeyErrorResponse(error);
    return serverErrorResponse(error, "Failed to delete the key", "api/vault/data-keys/[id]#DELETE", {
      accountId: auth.accountId,
      expose: false,
    });
  }
}
