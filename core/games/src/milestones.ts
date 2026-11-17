/**
 * Game milestones: the declaration's schema and the pure rules around it
 * (validation, dates). Shared by the platform (publication submit), the build
 * agent's tools, the validator and the play host. Types live in
 * `@dodi/types/milestones`.
 */
import { z } from "zod/v4";

import type { GameCommand, GameToParentMessage } from "@dodi/types/games";
import type {
  Milestone,
  MilestoneResult,
  Milestones,
  MilestoneState,
} from "@dodi/types/milestones";

export type {
  Milestone,
  MilestoneResult,
  Milestones,
  MilestoneState,
  RewardAssetOption,
  UnlockedAsset,
  UnlockedAssets,
} from "@dodi/types/milestones";
export { EMPTY_UNLOCKED_ASSETS } from "@dodi/types/milestones";

/** At most this many milestones per game (24 doors fit with room to spare). */
export const MAX_MILESTONES = 40;
export const MILESTONE_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const MAX_MILESTONE_LABEL_CHARS = 60;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The bridge event a game posts when the kid reaches a milestone. */
export const MILESTONE_REACHED_EVENT = "milestone_reached";
/** The host's answer command. */
export const SET_MILESTONE_RESULT_COMMAND = "set_milestone_result";

export const MILESTONE_RESULTS: readonly MilestoneResult[] = [
  "granted",
  "already_claimed",
  "not_available",
  "preview",
  "failed",
] as const;

/** `YYYY-MM-DD` that is a real calendar date. */
export function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

export const MilestoneSchema = z.object({
  key: z.string().regex(MILESTONE_KEY_PATTERN),
  label: z.string().trim().min(1).max(MAX_MILESTONE_LABEL_CHARS).optional(),
  reward: z.string().min(1).max(100).optional(),
  availableOn: z.string().refine(isCalendarDate, "expected YYYY-MM-DD").optional(),
});

export const MilestonesSchema = z
  .object({
    v: z.literal(1),
    items: z.array(MilestoneSchema).max(MAX_MILESTONES),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const item of value.items) {
      if (seen.has(item.key))
        ctx.addIssue({ code: "custom", message: `duplicate milestone key "${item.key}"` });
      seen.add(item.key);
    }
  });

export const MilestoneStateSchema = z.object({
  key: z.string(),
  label: z.string().optional(),
  isAvailable: z.boolean(),
  isClaimed: z.boolean(),
});

/**
 * Open a stored declaration. `{}` (the column default), a non-object or an
 * invalid shape reads as "no milestones" (null), never as an error: a game
 * without milestones plays exactly as before.
 */
export function parseMilestones(raw: unknown): Milestones | null {
  if (raw === null || typeof raw !== "object") return null;
  const parsed = MilestonesSchema.safeParse(raw);
  if (!parsed.success || parsed.data.items.length === 0) return null;
  return parsed.data as Milestones;
}

export type MilestonesCheck =
  | { ok: true; value: Milestones }
  | { ok: false; errors: string[] };

/**
 * Check a declaration someone wrote (the build agent, a CLI push, a
 * publication submit) and say what is wrong in words the writer can act on.
 * `knownRewards`, when given, is the set of reward ids the writer may use.
 */
export function checkMilestones(
  raw: unknown,
  knownRewards?: ReadonlySet<string>,
): MilestonesCheck {
  const parsed = MilestonesSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => {
        const path = issue.path.join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      }),
    };
  }
  const errors: string[] = [];
  if (knownRewards) {
    for (const item of parsed.data.items) {
      if (item.reward !== undefined && !knownRewards.has(item.reward))
        errors.push(`milestone "${item.key}": unknown reward "${item.reward}"`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: parsed.data as Milestones };
}

/** The device's local calendar date, `YYYY-MM-DD`. */
export function localDateOf(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The milestone's date has come on `today` (`YYYY-MM-DD`); no date means always. */
export function isMilestoneDateReached(
  milestone: Pick<Milestone, "availableOn">,
  today: string,
): boolean {
  return milestone.availableOn === undefined || milestone.availableOn <= today;
}

/** The milestones without their rewards (what a game, or another family, may see). */
export function withoutRewards(milestones: Milestones): Milestones {
  return {
    v: 1,
    items: milestones.items.map(({ key, label, availableOn }) => ({
      key,
      ...(label !== undefined ? { label } : {}),
      ...(availableOn !== undefined ? { availableOn } : {}),
    })),
  };
}

/**
 * Simulated states for hosts that grant nothing (the Studio stage, the agent's
 * screenshot check, previews), none claimed. Without `today` every milestone
 * is available, so a builder sees no dead doors; with it, availability follows
 * the dates (a parent previewing a Discover game sees today's state).
 */
export function previewMilestoneStates(
  milestones: Milestones | null,
  today?: string,
): MilestoneState[] | undefined {
  if (!milestones) return undefined;
  return milestones.items.map((m) => ({
    key: m.key,
    ...(m.label !== undefined ? { label: m.label } : {}),
    isAvailable: today === undefined || isMilestoneDateReached(m, today),
    isClaimed: false,
  }));
}

/** The key of a `milestone_reached` event, or null for any other message. */
export function milestoneReachedKeyOf(message: GameToParentMessage): string | null {
  if (message.type !== "game:event" || message.payload.event !== MILESTONE_REACHED_EVENT) return null;
  const key = (message.payload as Record<string, unknown>).key;
  return typeof key === "string" && MILESTONE_KEY_PATTERN.test(key) ? key : null;
}

/** The host's answer to a reached milestone. */
export function milestoneResultCommand(key: string, result: MilestoneResult): GameCommand {
  return { type: SET_MILESTONE_RESULT_COMMAND, payload: { key, result } };
}

/**
 * For hosts that grant nothing (Studio stage, previews, the public page): the
 * answer to a game message, or null when it is not a reached milestone.
 */
export function previewMilestoneReply(message: GameToParentMessage): GameCommand | null {
  const key = milestoneReachedKeyOf(message);
  return key === null ? null : milestoneResultCommand(key, "preview");
}
