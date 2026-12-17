import { NextResponse } from "next/server";
import { z } from "zod/v4";

import type { DataKeyError } from "@/services/data-keys";

/** Wire shapes of data keys. The server checks form only; it can open none of it. */
export const DataKeyIdSchema = z.string().regex(/^(kid|persona)-[A-Za-z0-9_-]{8,40}$/);
export const SealedKeySchema = z.string().startsWith("enc:v1:").max(2000);
export const NewDataKeySchema = z.object({ id: DataKeyIdSchema, key_enc: SealedKeySchema });

/** Whose data: `kind` + `subject_id`. */
export const SubjectSchema = z.object({
  kind: z.enum(["kid", "persona"]),
  subject_id: z.string().uuid(),
});

export function dataKeyErrorResponse(error: DataKeyError): NextResponse {
  return NextResponse.json(
    { error: error.code, code: error.code.toUpperCase() },
    { status: error.code === "not_found" ? 404 : 409 },
  );
}
