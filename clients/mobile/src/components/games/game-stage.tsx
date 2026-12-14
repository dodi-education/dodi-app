import type { ReactNode, Ref } from "react";
import { View } from "react-native";
import type { MilestoneState } from "@dodi/games/milestones";
import { STAGE, type StageBox, fitStage } from "@dodi/games/stage";
import type { GameGoal, GameSaveState, GameToParentMessage } from "@dodi/types/games";
import { gameStage } from "@dodi/ui-recipes";

import { cn } from "@/lib/cn";

import { GameSandbox, type GameProgressUpdate, type GameSandboxHandle } from "./game-sandbox";

interface GameStageProps {
  gameId: string;
  codeBundle: string;
  /** Learning goal + success criteria delivered to the game on init. */
  goal?: GameGoal;
  /** Saved state to restore on init (snapshot play). */
  savedState?: GameSaveState;
  /** Viewer locale delivered to the game on init (resolved by `dodi.translate`). */
  locale?: string;
  /** Milestone states delivered on init (games declaring milestones). */
  milestones?: MilestoneState[];
  /** Grant nothing: answer every reached milestone with `preview` (studio, previews). */
  isMilestonePreview?: boolean;
  /** Forwarded to the underlying sandbox so callers can send commands / snapshots. */
  sandboxRef?: Ref<GameSandboxHandle>;
  onMessage?: (message: GameToParentMessage) => void;
  onStateChange?: (state: Record<string, unknown>) => void;
  onCommandResult?: (state: Record<string, unknown>) => void;
  onProgress?: (update: GameProgressUpdate) => void;
  /** `framed`: white card (studio preview, play). `bleed`: no chrome, centered. */
  variant?: "framed" | "bleed";
  /**
   * The box the stage may fill (the measured space a non-scrolling view has
   * for it). The card is then sized with `fitStage` and centred horizontally.
   * Without it the card fills the column width.
   */
  fit?: StageBox;
  className?: string;
}

/**
 * An AI-generated game in the canonical fixed 4:5 portrait stage. By default
 * the card fills the column width, as the web renders it on a phone; that
 * suits a scrolling page (the studio's stage pane, the parent's preview).
 *
 * A view that does not scroll (the kid's play view) passes `fit`, the space it
 * has for the stage: the card then follows the web's height budget
 * (`fitStage`), because the full width at 4:5 is taller than that space on a
 * wide screen (a tablet, a phone in landscape) and would run under the footer
 * menu.
 */
export function GameStage({
  gameId,
  codeBundle,
  goal,
  savedState,
  locale,
  milestones,
  isMilestonePreview,
  sandboxRef,
  onMessage,
  onStateChange,
  onCommandResult,
  onProgress,
  variant = "framed",
  fit,
  className,
}: GameStageProps): ReactNode {
  const isFramed = variant === "framed";
  const card = (
    <View
      className={cn(!fit && "w-full", isFramed ? gameStage.framed : gameStage.bleed)}
      style={fit ? fitStage(fit) : { aspectRatio: STAGE.aspectW / STAGE.aspectH }}
    >
      <GameSandbox
        ref={sandboxRef}
        gameId={gameId}
        codeBundle={codeBundle}
        goal={goal}
        savedState={savedState}
        locale={locale}
        milestones={milestones}
        isMilestonePreview={isMilestonePreview}
        onMessage={onMessage}
        onStateChange={onStateChange}
        onCommandResult={onCommandResult}
        onProgress={onProgress}
      />
    </View>
  );
  // A fitted card is narrower than a wide column: centred, not stretched.
  if (isFramed) return <View className={cn("w-full", fit && "items-center", className)}>{card}</View>;
  return <View className={cn(gameStage.bleedWrap, className)}>{card}</View>;
}
