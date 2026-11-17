import { NextResponse } from "next/server";
import { z } from "zod/v4";

import { serviceDb } from "@/lib/db";
import { serverErrorResponse } from "@/lib/error-logs";
import { requireAuth } from "@/lib/resolve-auth";
import { listGameRewards } from "@/services/game-rewards";
import { getPlayableGame, isGameVisibleToKid } from "@/services/games";
import { getKid } from "@/services/kids";

/**
 * GET /api/games/[id]/rewards?kidId=: a published Discover game's milestones
 * with the rewards released so far (see services/game-rewards.ts). Only for a
 * kid of the caller's family who may play the game. A family's own private
 * game never comes here: its client reads the sealed declaration itself.
 */

interface RouteContext {
  params: Promise<{ id: string }>;
}

const UUID = z.string().uuid();

export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  const { id } = await context.params;
  const auth = await requireAuth(request);
  if (auth instanceof Response) return auth;
  const { accountId, db } = auth;

  const kidId = new URL(request.url).searchParams.get("kidId");
  if (!UUID.safeParse(id).success || !kidId || !UUID.safeParse(kidId).success) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  try {
    const kid = await getKid(db, kidId);
    if (!kid || kid.account_id !== accountId) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const game = await getPlayableGame(db, serviceDb, id);
    if (!game || !game.published_at) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (!(await isGameVisibleToKid(db, game, kid.id, accountId))) {
      return NextResponse.json({ error: "not_available" }, { status: 403 });
    }
    const milestones = await listGameRewards(serviceDb, id);
    if (!milestones) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(
      { milestones },
      // Releases move with the clock; never cache across the day boundary.
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return serverErrorResponse(error, "Failed to load rewards", "api/games/[id]/rewards#GET", {
      accountId,
    });
  }
}
