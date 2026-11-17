"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { GameStage } from "@/components/games/game-stage";
import { localDateOf, parseMilestones, previewMilestoneStates } from "@dodi/games/milestones";
import type { Json } from "@dodi/types/database";
import type { GameGoal } from "@dodi/types/games";

/**
 * Broadcast by the public action buttons' trash icon; remounts the stage so
 * the game restarts fresh. A window event (same pattern as kid-tab-reselect)
 * because the buttons live in the title-bar slot, not in this subtree.
 */
export const PUBLIC_GAME_RESET_EVENT = "public-game-reset";

const noSubscription = (): (() => void) => () => {};
const browserToday = (): string => localDateOf(new Date());
const serverToday = (): string | null => null;

/**
 * Anonymous play surface: just the sandboxed stage. No autosave, no play
 * tracking (game_plays requires an authed account + kid by RLS), no dodi
 * session — those live in GamePlayView for signed-in kids. Reset works
 * without an account: there is no saved state, so a fresh mount IS a reset.
 */
export function PublicGamePlay({
  gameId,
  codeBundle,
  goal,
  locale,
  milestones,
}: {
  gameId: string;
  codeBundle: string;
  goal?: GameGoal;
  locale?: string;
  /** The published milestones (no rewards): shown by today's date, nothing granted. */
  milestones?: Json;
}) {
  const [resetNonce, setResetNonce] = useState(0);
  // The visitor's local date: computed in the browser only (the page is server-rendered).
  const today = useSyncExternalStore(noSubscription, browserToday, serverToday);
  const declared = parseMilestones(milestones);
  // Wait for the date, so the very first dodi:init already carries the doors.
  const isWaitingForDate = declared !== null && today === null;

  useEffect(() => {
    const handleReset = () => setResetNonce((nonce) => nonce + 1);
    window.addEventListener(PUBLIC_GAME_RESET_EVENT, handleReset);
    return () =>
      window.removeEventListener(PUBLIC_GAME_RESET_EVENT, handleReset);
  }, []);

  if (isWaitingForDate) return null;

  return (
    <GameStage
      // Locale in the key: the game's language is fixed at init, so a locale
      // switch (cookie refresh or /{locale}/ navigation) must remount the
      // sandbox — without this the page UI would switch but the game wouldn't.
      key={`${resetNonce}:${locale ?? ""}`}
      gameId={gameId}
      codeBundle={codeBundle}
      goal={goal}
      locale={locale}
      milestones={declared && today ? previewMilestoneStates(declared, today) : undefined}
      isMilestonePreview
      variant="framed"
      align="start"
    />
  );
}
