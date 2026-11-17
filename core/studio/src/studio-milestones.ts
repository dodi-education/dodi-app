/**
 * The studio's milestone rewards editor, minus the screen: the parent picks
 * (or clears) the reward accessory a milestone gives. Milestone keys, labels
 * and dates belong to the game's code and change through a build; only the
 * reward is the parent's to switch here.
 *
 * E2EE: the declaration is sealed under the vault before it leaves the
 * device, like the build's own persist. Only `milestones` is written, so a
 * switch never touches the code, the version chain or the other settings.
 */
import { checkMilestones, type Milestones } from "@dodi/games/milestones";
import type { Game, Json } from "@dodi/types/database";
import type { RewardAssetOption } from "@dodi/types/milestones";
import { decryptGame, encryptGameFields } from "@dodi/vault/game-crypto";

import { sendJson } from "./http";
import type { StudioEditorPorts } from "./ports";

/** The declaration with `key` giving `reward` (null: nothing). The same object when nothing changes. */
export function withMilestoneReward(milestones: Milestones, key: string, reward: string | null): Milestones {
  const current = milestones.items.find((item) => item.key === key);
  if (!current || (current.reward ?? null) === reward) return milestones;
  return {
    v: 1,
    items: milestones.items.map((item) => {
      if (item.key !== key) return item;
      const { reward: _previous, ...rest } = item;
      return reward === null ? rest : { ...rest, reward };
    }),
  };
}

/** Which milestones give each reward (reward id → their keys), for "also at door 5" in the picker. */
export function milestonesByReward(milestones: Milestones): ReadonlyMap<string, string[]> {
  const byReward = new Map<string, string[]>();
  for (const item of milestones.items) {
    if (!item.reward) continue;
    byReward.set(item.reward, [...(byReward.get(item.reward) ?? []), item.key]);
  }
  return byReward;
}

export class MilestoneRewardError extends Error {
  constructor(readonly reason: "invalid" | "unknown_reward") {
    super(reason);
    this.name = "MilestoneRewardError";
  }
}

/**
 * Switch what one milestone gives and save the declaration (sealed). The new
 * reward must be one of `rewards`, the family's own reward accessories: a game
 * can't give anything else. The other milestones are written back as they
 * are, so one that points at a since deleted accessory never blocks a switch
 * elsewhere. Returns the saved declaration and the decrypted row (already in
 * the game cache); throws with the server's reason on a failed request.
 */
export async function setMilestoneReward(
  ports: Pick<StudioEditorPorts, "api" | "session" | "games">,
  gameId: string,
  milestones: Milestones,
  change: { key: string; reward: string | null },
  rewards: readonly Pick<RewardAssetOption, "id">[],
): Promise<{ milestones: Milestones; row: Game | null }> {
  if (change.reward !== null && !rewards.some((r) => r.id === change.reward)) {
    throw new MilestoneRewardError("unknown_reward");
  }
  const next = withMilestoneReward(milestones, change.key, change.reward);
  if (next === milestones) return { milestones, row: null };
  const checked = checkMilestones(next);
  if (!checked.ok) throw new MilestoneRewardError("invalid");
  const session = await ports.session();
  const sealed = encryptGameFields(session, { milestones: checked.value as unknown as Json });
  const res = await sendJson(ports.api, `/api/games/${gameId}`, "PATCH", sealed);
  const row = decryptGame(session, (await res.json()) as Game);
  ports.games.put(row);
  return { milestones: checked.value, row };
}
