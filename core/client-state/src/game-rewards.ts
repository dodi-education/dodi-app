/**
 * Milestones and their rewards for a kid's play, host side. The game reports a
 * reached milestone; this module decides whether it counts and grants its
 * reward into the kid's sealed unlocked set (kids.unlocked_assets_enc). The
 * game never decides availability and never names a reward.
 *
 * Where the rewards come from:
 * - the family's own (private) game: its decrypted declaration names the
 *   family's own reward accessories, read from the asset store;
 * - a Discover game: the declaration the server projects carries no reward
 *   ids; GET /api/games/[id]/rewards releases each milestone's reward once
 *   its date has started somewhere on Earth.
 * In both cases the device's local date then decides (an injectable clock).
 *
 * The unlocked set only grows. A claim refetches the kid, unions, seals and
 * writes it back; there is no server-side concurrency control, so a write
 * lost to another device heals the next time that milestone is reached
 * (already_claimed rewrites what is missing).
 */
import {
  isMilestoneDateReached,
  localDateOf,
  parseMilestones,
  type MilestoneResult,
  type Milestones,
  type MilestoneState,
  type UnlockedAsset,
  type UnlockedAssets,
} from "@dodi/games/milestones";
import type { Game, Kid } from "@dodi/types/database";
import { sealUnlockedAssets } from "@dodi/vault/kid-crypto";

import { customAssetRef } from "@dodi/character/character-catalog";
import { withAccessoryWorn, type CompanionLook } from "@dodi/character/character-look";

import {
  assetsForKid,
  customSocketsOf,
  type CharacterAssetEntry,
  type CharacterAssetStore,
} from "./character-asset-store";
import { activeCompanionOf, companionLookOf, saveCompanionLook, type CompanionDeps } from "./companions";
import type { ConnectivityStore } from "./connectivity-store";
import type { KidStore } from "./kid-store";
import type { PlatformApi } from "./platform";
import type { VaultStore } from "./vault-store";

/** Mirrors the kids.unlocked_assets_enc length CHECK. */
const MAX_SEALED_UNLOCKED_CHARS = 20000;

/** A reward accessory, as the unlocked set and the reveal need it. */
export interface RewardInfo {
  assetId: string;
  name: string;
  nameTranslations?: Record<string, string>;
  socket: string | null;
  /** The character the accessory is shaped for, when known. */
  fitsCharacter?: string;
  updatedAt: string;
}

/** One milestone of a game with what the host knows about its reward. */
export interface LoadedMilestone {
  key: string;
  label?: string;
  availableOn?: string;
  /** Discover games: the server released it (date started, accessory live). Own games: always. */
  isReleased: boolean;
  reward: RewardInfo | null;
}

/** GET /api/games/[id]/rewards, one milestone. */
interface RewardsResponseMilestone {
  key: string;
  label: string | null;
  available_on: string | null;
  is_released: boolean;
  reward: {
    id: string;
    kind: string;
    name: string;
    name_translations: Record<string, string>;
    socket: string | null;
    /** Absent on a platform from before the column. */
    fits_character?: string | null;
    updated_at: string;
  } | null;
}

export interface GameRewardsDeps {
  api: PlatformApi;
  vault: VaultStore;
  kids: KidStore;
  characterAssets: CharacterAssetStore;
  connectivity: ConnectivityStore;
  /** Injectable clock (tests). */
  now?: () => Date;
}

export interface ClaimOutcome {
  result: MilestoneResult;
  /** The reward granted (or already owned), for the reveal. */
  reward: RewardInfo | null;
}

export interface GameRewards {
  /** The game's milestones for this kid; null when it declares none. */
  load(
    game: Pick<Game, "id" | "milestones" | "is_system" | "publication_requested_at">,
    kidId: string,
  ): Promise<LoadedMilestone[] | null>;
  /** Init states for the game: available = released and the local date has come. */
  statesFor(gameId: string, milestones: readonly LoadedMilestone[], unlocked: UnlockedAssets | undefined): MilestoneState[];
  /** The kid reached `key`: grant its reward into the sealed set. */
  claim(input: {
    kidId: string;
    gameId: string;
    key: string;
    milestones: readonly LoadedMilestone[];
  }): Promise<ClaimOutcome>;
}

/** The declared milestones of a (decrypted) game row; null when none. */
export function declaredMilestonesOf(game: Pick<Game, "milestones">): Milestones | null {
  return parseMilestones(game.milestones);
}

/**
 * A plaintext published (or system) row: its rewards come from the server.
 * A private row's come from the family's own assets.
 */
export function isSharedGameRow(game: Pick<Game, "is_system" | "publication_requested_at">): boolean {
  return game.is_system || game.publication_requested_at != null;
}

function rewardOfAsset(asset: CharacterAssetEntry): RewardInfo {
  return {
    assetId: asset.id,
    name: asset.name,
    ...(asset.meta.nameTranslations ? { nameTranslations: asset.meta.nameTranslations } : {}),
    socket: asset.meta.socket ?? null,
    ...(asset.meta.fitsCharacter ? { fitsCharacter: asset.meta.fitsCharacter } : {}),
    updatedAt: asset.updatedAt,
  };
}

/** The reward's display name in `locale` (base language match), else its name. */
export function rewardNameIn(reward: Pick<RewardInfo, "name" | "nameTranslations">, locale: string): string {
  const names = reward.nameTranslations ?? {};
  return names[locale] ?? names[locale.split("-")[0] ?? ""] ?? reward.name;
}

function hasClaimed(unlocked: UnlockedAssets | undefined, gameId: string, key: string): boolean {
  return unlocked?.claimed?.[gameId]?.includes(key) ?? false;
}

/** The set with `key` claimed and the reward unlocked; the same object when nothing changes. */
export function withClaim(
  set: UnlockedAssets,
  input: { gameId: string; key: string; reward: RewardInfo | null; at: string },
): UnlockedAssets {
  const keys = set.claimed?.[input.gameId] ?? [];
  const hasKey = keys.includes(input.key);
  const hasAsset = !input.reward || input.reward.assetId in set.assets;
  if (hasKey && hasAsset) return set;
  const assets = { ...set.assets };
  if (input.reward && !hasAsset) {
    const entry: UnlockedAsset = {
      at: input.at,
      kind: "accessory",
      name: input.reward.name,
      ...(input.reward.nameTranslations ? { nameTranslations: input.reward.nameTranslations } : {}),
      socket: input.reward.socket,
      ...(input.reward.fitsCharacter ? { fitsCharacter: input.reward.fitsCharacter } : {}),
      updatedAt: input.reward.updatedAt,
      gameId: input.gameId,
    };
    assets[input.reward.assetId] = entry;
  }
  return {
    v: 1,
    assets,
    claimed: { ...set.claimed, [input.gameId]: hasKey ? keys : [...keys, input.key] },
  };
}

export function createGameRewards(deps: GameRewardsDeps): GameRewards {
  const now = deps.now ?? (() => new Date());
  const loading = new Map<string, Promise<LoadedMilestone[] | null>>();
  // One claim at a time per kid on this device: two doors opened quickly must
  // not both read the old set and overwrite each other.
  const claimQueues = new Map<string, Promise<unknown>>();

  async function loadShared(gameId: string, kidId: string, declared: Milestones): Promise<LoadedMilestone[]> {
    const locked = (): LoadedMilestone[] =>
      declared.items.map((m) => ({
        key: m.key,
        ...(m.label !== undefined ? { label: m.label } : {}),
        ...(m.availableOn !== undefined ? { availableOn: m.availableOn } : {}),
        isReleased: false,
        reward: null,
      }));
    try {
      const res = await deps.api.request(`/api/games/${gameId}/rewards?kidId=${encodeURIComponent(kidId)}`);
      // Offline or refused: nothing can be granted, already reached ones still show.
      if (!res.ok) return locked();
      const body = (await res.json()) as { milestones?: RewardsResponseMilestone[] };
      return (body.milestones ?? []).map((m) => ({
        key: m.key,
        ...(m.label ? { label: m.label } : {}),
        ...(m.available_on ? { availableOn: m.available_on } : {}),
        isReleased: m.is_released,
        reward:
          m.reward && m.reward.kind === "accessory"
            ? {
                assetId: m.reward.id,
                name: m.reward.name,
                ...(Object.keys(m.reward.name_translations).length > 0
                  ? { nameTranslations: m.reward.name_translations }
                  : {}),
                socket: m.reward.socket,
                ...(m.reward.fits_character ? { fitsCharacter: m.reward.fits_character } : {}),
                updatedAt: m.reward.updated_at,
              }
            : null,
      }));
    } catch {
      return locked();
    }
  }

  async function loadOwn(declared: Milestones): Promise<LoadedMilestone[]> {
    const assets = await deps.characterAssets
      .getState()
      .load()
      .catch(() => [] as CharacterAssetEntry[]);
    const byId = new Map(assets.filter((a) => a.kind === "accessory").map((a) => [a.id, a] as const));
    return declared.items.map((m) => {
      const asset = m.reward ? byId.get(m.reward) : undefined;
      return {
        key: m.key,
        ...(m.label !== undefined ? { label: m.label } : {}),
        ...(m.availableOn !== undefined ? { availableOn: m.availableOn } : {}),
        // A reward accessory the family deleted: the milestone still opens, it just gives nothing.
        isReleased: true,
        reward: asset ? rewardOfAsset(asset) : null,
      };
    });
  }

  async function runClaim(input: {
    kidId: string;
    gameId: string;
    key: string;
    milestones: readonly LoadedMilestone[];
  }): Promise<ClaimOutcome> {
    const milestone = input.milestones.find((m) => m.key === input.key);
    if (!milestone) return { result: "not_available", reward: null };
    const today = localDateOf(now());
    if (!milestone.isReleased || !isMilestoneDateReached(milestone, today)) {
      return { result: "not_available", reward: null };
    }
    const session = deps.vault.getState().session;
    if (!session || !deps.connectivity.getState().isOnline) return { result: "failed", reward: milestone.reward };

    try {
      // Fresh copy: another device may have written the set since this one loaded it.
      const kid = await deps.kids.getState().loadOne(input.kidId, true);
      if (!kid) return { result: "failed", reward: milestone.reward };
      const current = kid.unlocked_assets ?? { v: 1, assets: {} };
      const wasClaimed = hasClaimed(current, input.gameId, input.key);
      const next = withClaim(current, {
        gameId: input.gameId,
        key: input.key,
        reward: milestone.reward,
        at: now().toISOString(),
      });
      if (next !== current) {
        const sealed = sealUnlockedAssets(session.forKid(input.kidId), next);
        if (sealed.length > MAX_SEALED_UNLOCKED_CHARS) return { result: "failed", reward: milestone.reward };
        const res = await deps.api.request(`/api/kids/${input.kidId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ unlocked_assets_enc: sealed }),
        });
        if (!res.ok) return { result: "failed", reward: milestone.reward };
        deps.kids.getState().patchLocal(input.kidId, { unlocked_assets_enc: sealed, unlocked_assets: next });
      }
      return { result: wasClaimed ? "already_claimed" : "granted", reward: milestone.reward };
    } catch {
      return { result: "failed", reward: milestone.reward };
    }
  }

  return {
    load(game, kidId) {
      const declared = declaredMilestonesOf(game);
      if (!declared) return Promise.resolve(null);
      if (!isSharedGameRow(game)) return loadOwn(declared);
      const flightKey = `${game.id}:${kidId}`;
      const inFlight = loading.get(flightKey);
      if (inFlight) return inFlight;
      const promise = loadShared(game.id, kidId, declared);
      loading.set(flightKey, promise);
      void promise.finally(() => loading.delete(flightKey));
      return promise;
    },

    statesFor(gameId, milestones, unlocked) {
      const today = localDateOf(now());
      return milestones.map((m) => ({
        key: m.key,
        ...(m.label !== undefined ? { label: m.label } : {}),
        isAvailable: m.isReleased && isMilestoneDateReached(m, today),
        isClaimed: hasClaimed(unlocked, gameId, m.key),
      }));
    },

    claim(input) {
      const previous = claimQueues.get(input.kidId) ?? Promise.resolve();
      const next = previous.then(() => runClaim(input));
      claimQueues.set(
        input.kidId,
        next.catch(() => {}),
      );
      return next;
    },
  };
}

/**
 * "Put it on": the kid's active companion wears the reward, replacing what sat
 * on its socket. Rejects like saveCompanionLook (vault_locked, request errors).
 */
export async function wearReward(
  deps: CompanionDeps & { characterAssets: CharacterAssetStore },
  kidId: string,
  reward: Pick<RewardInfo, "assetId" | "socket">,
): Promise<void> {
  const kid = deps.kids.getState().byId[kidId] ?? (await deps.kids.getState().loadOne(kidId));
  if (!kid) throw new Error("kid_not_found");
  const companion = activeCompanionOf(kid);
  if (!companion) throw new Error("companion_not_found");
  const look = lookWithReward(kid, reward, deps.characterAssets.getState().assets);
  await saveCompanionLook(deps, kidId, companion.id, look);
}

/**
 * The kid's active companion's look wearing the reward (one per socket), for
 * the reveal's try-on and for "Put it on".
 */
export function lookWithReward(
  kid: Pick<Kid, "companions" | "active_companion_id" | "unlocked_assets">,
  reward: Pick<RewardInfo, "assetId" | "socket">,
  assets: readonly CharacterAssetEntry[] | null,
): CompanionLook {
  const sockets = new Map(customSocketsOf(assetsForKid(assets, kid.unlocked_assets)));
  if (reward.socket) sockets.set(reward.assetId, reward.socket);
  return withAccessoryWorn(companionLookOf(activeCompanionOf(kid)), customAssetRef(reward.assetId), sockets);
}

/**
 * The kid's games with a milestone to reach today (released, date come, not
 * yet claimed), for the home card. Pure over what the caller already loaded.
 */
export function openMilestoneToday(
  rewards: Pick<GameRewards, "statesFor">,
  gameId: string,
  milestones: readonly LoadedMilestone[],
  unlocked: UnlockedAssets | undefined,
): MilestoneState | null {
  const states = rewards.statesFor(gameId, milestones, unlocked);
  // The newest available door: today's, when the kid catches up on missed ones.
  return [...states].reverse().find((s) => s.isAvailable && !s.isClaimed) ?? null;
}
