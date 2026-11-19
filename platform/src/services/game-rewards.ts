/**
 * Rewards of a published Discover game, released one milestone at a time.
 *
 * The published row's milestones name reward accessories (the publisher's own
 * reward assets, checked on submit). Other families never see those ids in a
 * game projection (see publicMilestones in ./discover); a kid's client asks
 * here, and gets a milestone's reward only once its date has started
 * somewhere on Earth (UTC+14) and its accessory is live. The client then
 * checks the device's local date, so a clock set forward gains at most about
 * a day. The server learns that a kid opened the rewards of a game it already
 * plays; which milestones the kid reached stays in the kid's sealed set.
 */
import { parseMilestones } from "@dodi/games/milestones";
import type { CharacterAssetKind, Json } from "@dodi/types/database";

import type { Db } from "@/lib/db";

/** The earliest time zone (UTC+14) is this far ahead of UTC. */
const EARLIEST_ZONE_OFFSET_MS = 14 * 3_600_000;

export interface GameRewardAsset {
  id: string;
  kind: CharacterAssetKind;
  name: string;
  name_translations: Record<string, string>;
  socket: string | null;
  /** The character the accessory is shaped for; null when unknown. */
  fits_character: string | null;
  updated_at: string;
}

export interface GameRewardMilestone {
  key: string;
  label: string | null;
  available_on: string | null;
  /** The date has started somewhere and (when it has a reward) the accessory is live. */
  is_released: boolean;
  /** Present only once released. */
  reward: GameRewardAsset | null;
}

/** The newest calendar date that has started somewhere on Earth at `now`. */
export function earliestStartedDate(now: Date): string {
  return new Date(now.getTime() + EARLIEST_ZONE_OFFSET_MS).toISOString().slice(0, 10);
}

function namesOf(raw: Json): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

/**
 * The milestones of a LIVE published game with their released rewards, or
 * null when the game is not live. Service handle: the rows belong to the
 * publisher. Callers check the game is visible to the kid first.
 */
export async function listGameRewards(
  service: Db,
  gameId: string,
  now: Date = new Date(),
): Promise<GameRewardMilestone[] | null> {
  const game = await service
    .selectFrom("games")
    .select(["milestones", "account_id"])
    .where("id", "=", gameId)
    .where("published_at", "is not", null)
    .executeTakeFirst();
  if (!game) return null;
  const milestones = parseMilestones(game.milestones);
  if (!milestones) return [];

  const started = earliestStartedDate(now);
  const isDateReleased = (availableOn: string | undefined): boolean =>
    availableOn === undefined || availableOn <= started;

  const rewardIds = [
    ...new Set(
      milestones.items.flatMap((m) => (m.reward && isDateReleased(m.availableOn) ? [m.reward] : [])),
    ),
  ];
  const assets =
    rewardIds.length > 0 && game.account_id
      ? await service
          .selectFrom("published_character_assets")
          .select(["id", "kind", "name", "name_translations", "socket", "fits_character", "updated_at"])
          .where("id", "in", rewardIds)
          // Defence in depth: the submit check already proved both.
          .where("account_id", "=", game.account_id)
          .where("is_reward", "=", true)
          .where("published_at", "is not", null)
          .execute()
      : [];
  const byId = new Map(assets.map((a) => [a.id, a] as const));

  return milestones.items.map((m) => {
    const asset = m.reward ? byId.get(m.reward) : undefined;
    const isReleased = isDateReleased(m.availableOn) && (m.reward === undefined || asset !== undefined);
    return {
      key: m.key,
      label: m.label ?? null,
      available_on: m.availableOn ?? null,
      is_released: isReleased,
      reward:
        isReleased && asset
          ? {
              id: asset.id,
              kind: asset.kind,
              name: asset.name,
              name_translations: namesOf(asset.name_translations),
              socket: asset.socket,
              fits_character: asset.fits_character,
              updated_at: asset.updated_at,
            }
          : null,
    };
  });
}
