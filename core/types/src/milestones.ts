/**
 * Game milestones: named points a game reports (an Advent calendar's doors, a
 * game's levels). The host, not the game, decides what a milestone unlocks and
 * whether its date has come. Stored with the game (`games.milestones`): sealed
 * while the game is private, plaintext on a publication copy.
 */

/** One declared milestone. */
export interface Milestone {
  /** Stable slug the game reports (`door-01`, `level-3`). */
  key: string;
  /** Short display label ("Door 1"). */
  label?: string;
  /**
   * The reward accessory's id: the family's own `character_assets` id on a
   * private game, a `published_character_assets` id on a publication copy.
   */
  reward?: string;
  /** Local calendar date from which the milestone can be reached, `YYYY-MM-DD`. */
  availableOn?: string;
}

/** The stored declaration (`games.milestones`, once opened). */
export interface Milestones {
  v: 1;
  items: Milestone[];
}

/** What the game sees of one milestone in `dodi:init`. */
export interface MilestoneState {
  key: string;
  label?: string;
  /** The date has come (and, for a Discover game, the server released it). */
  isAvailable: boolean;
  /** This kid already reached it. */
  isClaimed: boolean;
}

/** The host's answer to `milestone_reached`. */
export type MilestoneResult =
  | "granted"
  | "already_claimed"
  | "not_available"
  | "preview"
  | "failed";

/** A reward accessory the Studio's build agent can attach to a milestone. */
export interface RewardAssetOption {
  id: string;
  name: string;
  description: string;
  /** The accessory's socket (`socket_head_top`, ...). */
  socket: string | null;
}

/** One reward a kid has unlocked: what the Look panel needs to show and load it. */
export interface UnlockedAsset {
  /** ISO time of the unlock. */
  at: string;
  kind: "accessory";
  name: string;
  nameTranslations?: Record<string, string>;
  socket: string | null;
  /** The character the accessory is shaped for (a slug such as "dodi"), when known. A hint, never a lock. */
  fitsCharacter?: string;
  /** The asset's `updated_at` when unlocked (cache key for its file). */
  updatedAt: string;
  /** The game that granted it. */
  gameId?: string;
}

/** A kid's sealed unlocked set (`kids.unlocked_assets_enc`, once opened). Grow-only. */
export interface UnlockedAssets {
  v: 1;
  /** Reward accessories the kid may wear, by asset id. */
  assets: Record<string, UnlockedAsset>;
  /** Milestone keys the kid reached, by game id (also milestones without a reward). */
  claimed?: Record<string, string[]>;
}

export const EMPTY_UNLOCKED_ASSETS: UnlockedAssets = { v: 1, assets: {} };
