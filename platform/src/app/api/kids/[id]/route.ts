import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import {
  CompanionError,
  getActiveCompanion,
  setActiveCompanion,
  updateCompanion,
} from "@/services/companions";
import {
  deleteKid,
  getKid,
  updateKid,
} from "@/services/kids";

const UpdateKidSchema = z.object({
  // Personal fields (display_name, birthdate, parent_notes) arrive as opaque
  // client-encrypted ciphertext. social_id stays plaintext (public handle).
  display_name: z.string().min(1).max(2000).optional(),
  social_id: z
    .string()
    .min(3)
    .max(30)
    .regex(/^[A-Z0-9-]+$/, "Only uppercase letters, numbers, and hyphens")
    .optional(),
  birthdate: z.string().max(2000).nullable().optional(),
  language: z.string().min(2).max(5).optional(),
  // Compatibility input for older clients: the persona now lives on the
  // companion, so this sets the ACTIVE companion's persona.
  active_persona_id: z.string().uuid().nullable().optional(),
  active_companion_id: z.string().uuid().optional(),
  memory: z.string().max(100000).nullable().optional(),
  // With `memory`: the memory_version the edit started from. A dossier that
  // changed since (a conversation was processed) is a 409 MEMORY_CHANGED.
  expected_memory_version: z.number().int().min(1).optional(),
  parent_notes: z.string().max(200000).nullable().optional(),
  // avatar_config + avatar_pin arrive as opaque client-encrypted ciphertext
  // (avatar_config is an enc:v1: JSON string stored in the jsonb column).
  avatar_config: z.string().max(8000).nullable().optional(),
  avatar_pin: z.string().max(4000).nullable().optional(),
  // What the kid unlocked by playing (reward accessories): an opaque enc:v1
  // record. The server never learns which rewards; the client unions and
  // writes the whole set back.
  unlocked_assets_enc: z.string().max(20000).nullable().optional(),
  date_preferences: z.record(z.string(), z.any()).nullable().optional(),
  // Parent-controlled friend settings (plaintext, server-enforced). The friend
  // identity keys are published via POST /api/kids/[id]/friend-keys, not here.
  can_add_friends: z.boolean().optional(),
  can_be_added_as_friend: z.boolean().optional(),
  can_change_companion_avatar: z.boolean().optional(),
  incoming_friend_requests_require_parent_approval: z.boolean().optional(),
  outgoing_friend_requests_require_parent_approval: z.boolean().optional(),
  // Persisted Dodi listening state (plaintext operational): an ISO timestamp
  // when the kid turned Dodi's listening off (mic muted), or null to re-enable.
  // Output stays allowed while deaf; full silence is muted_dodi_at.
  deafened_dodi_at: z.iso.datetime().nullable().optional(),
  // Persisted Dodi output mute (plaintext operational): an ISO timestamp when the
  // kid muted Dodi's audio output, or null to re-enable sound. Orthogonal to
  // deafened_dodi_at.
  muted_dodi_at: z.iso.datetime().nullable().optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request, { device: { kidId: id } });
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  try {
    const kid = await getKid(db, id);
    if (!kid || kid.account_id !== accountId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json(kid);
  } catch (error) {
    return serverErrorResponse(error, "Failed to fetch kid", "api/kids/[id]#GET", {
      accountId,
      expose: false,
    });
  }
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  // Verify ownership
  const existing = await getKid(db, id);
  if (!existing || existing.account_id !== accountId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body: unknown = await request.json();
  const result = UpdateKidSchema.safeParse(body);

  if (!result.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: result.error.issues },
      { status: 400 },
    );
  }

  const {
    active_persona_id,
    active_companion_id,
    expected_memory_version,
    ...kidUpdates
  } = result.data;
  try {
    if (active_companion_id !== undefined) {
      await setActiveCompanion(db, accountId, id, active_companion_id);
    }
    if (active_persona_id !== undefined) {
      const active = await getActiveCompanion(db, accountId, id);
      if (active) {
        await updateCompanion(db, accountId, active.id, { persona_id: active_persona_id });
      }
    }
    const kid =
      Object.keys(kidUpdates).length > 0
        ? await updateKid(db, id, kidUpdates, {
            expectedMemoryVersion: expected_memory_version,
          })
        : await getKid(db, id);
    if (!kid) {
      return NextResponse.json(
        { error: "The memory changed in the meantime", code: "MEMORY_CHANGED" },
        { status: 409 },
      );
    }
    return NextResponse.json(kid);
  } catch (error) {
    if (error instanceof CompanionError) {
      return NextResponse.json({ error: error.code }, { status: 404 });
    }
    return serverErrorResponse(error, "Failed to update kid", "api/kids/[id]#PATCH", {
      accountId,
    });
  }
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  // Verify ownership
  const existing = await getKid(db, id);
  if (!existing || existing.account_id !== accountId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    await deleteKid(db, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return serverErrorResponse(error, "Failed to delete kid", "api/kids/[id]#DELETE", {
      accountId,
      expose: false,
    });
  }
}
