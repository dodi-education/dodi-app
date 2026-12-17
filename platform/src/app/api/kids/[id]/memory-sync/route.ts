import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { getKid } from "@/services/kids";
import { MemorySyncError, applyMemorySync } from "@/services/memory";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const SourcesSchema = z
  .array(
    z.object({
      id: z.string().uuid().optional(),
      transcript_entry_id: z.string().uuid(),
      relation: z.enum(["supports", "contradicts"]).default("supports"),
    }),
  )
  .min(1)
  .max(50);

/**
 * Apply the results of one client-side memory analysis, in one transaction:
 * - create memories (+ supports sources)
 * - reinforce (add supports sources to existing memories)
 * - system-discard (contradicts + discard fields)
 * - the encrypted kids.memory dossier
 * - mark transcripts processed, unless they grew since they were read
 *
 * Memory and source ids are client-generated, so the dossier can cite them in
 * the same request. 409 MEMORY_CHANGED (nothing written) when the dossier is no
 * longer at `expectedMemoryVersion`. All content fields are opaque ciphertext.
 */
const SyncSchema = z.object({
  creates: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        content_enc: z.string().min(1).max(20000),
        category: z.string().max(64).nullable().optional(),
        sources: SourcesSchema,
      }),
    )
    .max(50)
    .default([]),
  reinforces: z
    .array(z.object({ memoryId: z.string().uuid(), sources: SourcesSchema }))
    .max(50)
    .default([]),
  discards: z
    .array(
      z.object({
        memoryId: z.string().uuid(),
        transcriptEntryId: z.string().uuid(),
      }),
    )
    .max(50)
    .default([]),
  processedTranscripts: z
    .array(z.object({ id: z.string().uuid(), version: z.number().int().min(1) }))
    .max(30)
    .default([]),
  /** Apps released before versions: closes the days whatever happened since. */
  markProcessedTranscriptIds: z.array(z.string().uuid()).max(30).default([]),
  expectedMemoryVersion: z.number().int().min(1).optional(),
  /** Opaque enc:v1: dossier markdown; omit to leave kids.memory unchanged. */
  memoryDossierEnc: z.string().max(100000).nullable().optional(),
});

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const { id: kidId } = await context.params;
  const auth = await requireAuth(request, { device: { kidId } });
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  try {
    const kid = await getKid(db, kidId);
    if (!kid || kid.account_id !== accountId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const body: unknown = await request.json();
    const parsed = SyncSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const { markProcessedTranscriptIds, processedTranscripts, creates, ...rest } =
      parsed.data;
    const result = await applyMemorySync(db, {
      accountId,
      kidId,
      ...rest,
      creates: creates.map((c) => ({ ...c, category: c.category ?? null })),
      processedTranscripts: [
        ...processedTranscripts,
        ...markProcessedTranscriptIds.map((id) => ({ id })),
      ],
    });
    if (result.status === "conflict") {
      return NextResponse.json(
        {
          error: "The memory changed in the meantime",
          code: "MEMORY_CHANGED",
          memoryVersion: result.memoryVersion,
        },
        { status: 409 },
      );
    }
    return NextResponse.json({
      memoryVersion: result.memoryVersion,
      processedTranscriptIds: result.processedTranscriptIds,
    });
  } catch (error) {
    if (error instanceof MemorySyncError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return serverErrorResponse(
      error,
      "Failed to sync memory",
      "api/kids/[id]/memory-sync#POST",
      { accountId },
    );
  }
}
