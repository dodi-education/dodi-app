import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  View,
} from "react-native";
import { useLocale, useTranslations } from "use-intl";
import { createGameCompanion } from "@dodi/client-state/game-companion";
import {
  type CapturedSnapshot,
  type GamePlayInfo,
  type GamePlayProps,
  createGamePlaySession,
  playGoal,
} from "@dodi/client-state/game-play";
import type { RewardInfo } from "@dodi/client-state/game-rewards";
import { SNAPSHOT_THUMBNAIL } from "@dodi/client-state/snapshots";
import type { MilestoneState } from "@dodi/games/milestones";
import { fitStage } from "@dodi/games/stage";
import type { GameSaveState } from "@dodi/types/games";
import { type SnapshotFlashRect, gamePlayActions as a, snapshotFlashTarget } from "@dodi/ui-recipes";

import { nativeImageOps } from "@/adapters/image-ops";
import { GameStage } from "@/components/games/game-stage";
import type { GameSandboxHandle } from "@/components/games/game-sandbox";
import { KidButton } from "@/components/kid/kid-button";
import { kidShadowStyle } from "@/components/kid/kid-shadow";
import { KidText } from "@/components/kid/kid-text";
import { Icon } from "@/components/ui";
import { useVaultStore } from "@/lib/client-state";
import { cn } from "@/lib/cn";
import { useDodiSessionStore } from "@/lib/dodi-session-store";
import { gameGenerators } from "@/lib/game-generators";
import { gamePlayDeps } from "@/lib/game-play-deps";
import { measureKidNavItem } from "@/lib/kid-nav-rects";
import { type StageArea, nextStageArea } from "@/lib/stage-area";
import { clearSnapshotFlash, showSnapshotFlash } from "@/lib/snapshot-flash-store";
import { useDodiContext } from "@/lib/use-dodi-context";

import { GameViewShell } from "./game-view-shell";
import { RewardReveal } from "./reward-reveal";

interface GamePlayViewProps extends GamePlayProps {
  kidId: string;
}

/**
 * A kid playing a game or a snapshot (web: components/games/game-play-view),
 * phone layout: title bar with the photo + reset buttons, the error banner,
 * the 4:5 stage.
 *
 * App-only: the view fills the kid chrome's full-mode page, which does not
 * scroll, and measures the space left for the stage (above the footer menu).
 * The stage is fitted into that box (`fitStage`, the web's height budget), so
 * on a wide screen (a tablet, a phone in landscape) it no longer runs under
 * the footer menu, as "the full width at 4:5" did.
 *
 * Progress/success, play tracking, the autosave slot and
 * snapshot capture → seal → save run in the shared play session
 * (`@dodi/client-state/game-play`); dodi's side of the play (its game
 * commands, drawings, texts, read-alouds, snapshots) in the shared game
 * companion (`@dodi/client-state/game-companion`). This view holds UI state
 * only.
 */
export function GamePlayView({ kidId, ...game }: GamePlayViewProps) {
  const t = useTranslations("games");
  const tSnapshots = useTranslations("snapshots");
  // In the kid view this is the kid's language.
  const locale = useLocale();
  const {
    gameId,
    title,
    description,
    codeBundle,
    markdown,
    learningGoal,
    successDefinition,
    successCriteria,
    progressKind,
    capabilities,
    drawingStyle,
    snapshot,
    inlineContext,
    milestoneSource,
  } = game;

  // Declare dodi's context for this game (or snapshot session).
  useDodiContext({
    context: {
      type: "game",
      gameId,
      snapshotId: snapshot?.id,
      inline: inlineContext,
      markdown,
      codeBundle,
      gameState: {},
      capabilities,
    },
    displayMode: "full",
    kidId,
  });

  const updateGameState = useDodiSessionStore((s) => s.updateGameState);
  const setOnRunCommands = useDodiSessionStore((s) => s.setOnRunCommands);
  const setOnRequestSnapshot = useDodiSessionStore((s) => s.setOnRequestSnapshot);
  const resetGameAssistance = useDodiSessionStore((s) => s.resetGameAssistance);

  const sandboxRef = useRef<GameSandboxHandle | null>(null);
  const stageRef = useRef<View | null>(null);
  // The space the stage has (the area below the title bar and error banner),
  // see lib/stage-area: the stage is fitted into `box`, and the open keyboard
  // (a game's text field) shortens only what is visible, never the stage.
  const [stageArea, setStageArea] = useState<StageArea | null>(null);
  const isKeyboardOpenRef = useRef(false);
  useEffect(() => {
    // iOS lifts the page as the keyboard starts to move (the "will" events);
    // Android has only the "did" events, and lifts on them.
    const isIos = Platform.OS === "ios";
    const shown = Keyboard.addListener(isIos ? "keyboardWillShow" : "keyboardDidShow", () => {
      isKeyboardOpenRef.current = true;
    });
    const hidden = Keyboard.addListener(isIos ? "keyboardWillHide" : "keyboardDidHide", () => {
      isKeyboardOpenRef.current = false;
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  const handleStageAreaLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setStageArea((current) => nextStageArea(current, { width, height }, isKeyboardOpenRef.current));
  }, []);
  const stageBox = stageArea?.box ?? null;
  const stageSize = stageBox ? fitStage(stageBox) : null;
  // The area scrolls only while the stage is taller than what is visible: the
  // keyboard is open, or the box is below the stage's height floor (a phone in
  // landscape). Everywhere else a drag or drawing game never fights a scroll.
  const isStageScrollable = !!stageArea && !!stageSize && stageSize.height > stageArea.viewHeight;
  const [gameError, setGameError] = useState<string | null>(null);
  const [reward, setReward] = useState<RewardInfo | null>(null);

  const goal = useMemo(
    () => playGoal({ progressKind, successCriteria, learningGoal, successDefinition }),
    [progressKind, successCriteria, learningGoal, successDefinition],
  );
  const isSnapshotSession = !!snapshot;
  const playInfo = useMemo<GamePlayInfo>(
    () => ({
      gameId,
      kidId,
      title,
      description,
      codeBundle,
      markdown,
      capabilities,
      drawingStyle,
      goal,
      snapshot,
      inlineContext,
      milestoneSource,
    }),
    [
      gameId,
      kidId,
      title,
      description,
      codeBundle,
      markdown,
      capabilities,
      drawingStyle,
      goal,
      snapshot,
      inlineContext,
      milestoneSource,
    ],
  );

  // One session per mounted view, kept on the current props (before the
  // play/autosave effects below run) and on this view's handlers.
  const [playSession] = useState(() => createGamePlaySession(gamePlayDeps(), playInfo));
  useEffect(() => {
    playSession.update(playInfo);
  }, [playSession, playInfo]);

  // dodi's side of the play, kept on the current props like the session.
  const [companion] = useState(() =>
    createGameCompanion({ session: useDodiSessionStore, generators: gameGenerators }, playInfo),
  );
  useEffect(() => {
    companion.update(playInfo);
  }, [companion, playInfo]);

  // A capture of the game surface: the game's own first (best for canvas
  // games), the shim as fallback (analyze_game_state, snapshot thumbnails).
  const requestSnapshot = useCallback(
    (): Promise<string | null> =>
      sandboxRef.current?.requestSnapshot({ preferGameCapture: true }) ?? Promise.resolve(null),
    [],
  );

  useEffect(() => {
    playSession.setHost({
      sandbox: () => sandboxRef.current,
      // The host-observed "asking dodi" count joins the success metrics.
      assistanceCount: () => useDodiSessionStore.getState().gameAssistanceCount,
      captureImage: requestSnapshot,
      thumbnail: (dataUrl) => nativeImageOps.downscale(dataUrl, SNAPSHOT_THUMBNAIL),
      unknownCommandError: () => t("unknownCommandError"),
      onGameError: setGameError,
      onGameTextRequest: (request) => companion.handleGameTextRequest(request),
      onGameVoiceRequest: (text) => companion.handleGameVoiceRequest(text),
      onRewardGranted: setReward,
    });
  }, [playSession, companion, requestSnapshot, t]);

  const handleStateChange = useCallback(
    (state: Record<string, unknown>) => {
      // dodi's view of the game (read_game_state, deferred tool answers).
      updateGameState(state);
      // Progress + the debounced autosave (games push state after each interaction).
      playSession.handleState(state);
    },
    [updateGameState, playSession],
  );

  // A play record from mount to unmount (none for snapshot sessions); each
  // play counts the kid's questions to dodi afresh.
  useEffect(() => {
    resetGameAssistance();
    return playSession.beginPlay();
  }, [gameId, kidId, isSnapshotSession, resetGameAssistance, playSession]);

  // ── Autosave: restore the kid's resume slot before the stage mounts ─────
  const vaultSession = useVaultStore((s) => s.session);
  const vaultStatus = useVaultStore((s) => s.status);
  const [autosave, setAutosave] = useState<{
    checked: boolean;
    savedState?: GameSaveState;
    /** For dodi:init, loaded with the slot (games declaring milestones). */
    milestones?: MilestoneState[];
  }>(() => ({
    checked: isSnapshotSession,
  }));
  const autosaveCheckedRef = useRef(isSnapshotSession);

  useEffect(() => {
    if (autosaveCheckedRef.current) return;
    if (!vaultSession) {
      // The kid view unlocks the vault silently; if it settles locked
      // anyway, start fresh rather than withholding the game.
      // Deferred off the synchronous effect tick (set-state-in-effect).
      if (vaultStatus === "locked" || vaultStatus === "needs-setup") {
        autosaveCheckedRef.current = true;
        void Promise.resolve().then(() => setAutosave({ checked: true }));
      }
      return;
    }
    let isCurrent = true;
    void Promise.all([playSession.loadAutosave(vaultSession), playSession.loadMilestones()]).then(
      ([savedState, milestones]) => {
        if (!isCurrent) return;
        autosaveCheckedRef.current = true;
        setAutosave({ checked: true, savedState, milestones });
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [kidId, gameId, vaultSession, vaultStatus, playSession]);

  // ── Reset: remount the sandbox with no saved state; the fresh state
  // autosaves over the slot so the reset survives a restart.
  const [resetNonce, setResetNonce] = useState(0);
  const resetGame = useCallback(() => {
    setGameError(null);
    // Fresh state, but the milestones stay what the kid reached.
    setAutosave((current) => ({ checked: true, milestones: current.milestones }));
    void playSession.loadMilestones().then((milestones) => setAutosave((current) => ({ ...current, milestones })));
    setResetNonce((nonce) => nonce + 1);
    playSession.restartFresh();
  }, [playSession]);

  useEffect(() => () => playSession.dispose(), [playSession]);

  // iOS-screenshot-style feedback: the capture shrinks from the stage into a
  // small card above the Snapshots nav item (see SnapshotFlash). Everything the
  // flash needs is decided here, before it shows: the stage and nav rects and
  // the reduced-motion setting (fixed for the flash's life). It renders in the
  // kid chrome's full-window SnapshotFlashHost, since it lands outside this view.
  const flashIdRef = useRef<number | null>(null);
  const triggerSnapshotFlash = useCallback((content: CapturedSnapshot) => {
    const image = content.rawSnapshot ?? content.info.thumbnail;
    const stage = stageRef.current;
    if (!image || !stage) return;
    const stageRect = new Promise<SnapshotFlashRect>((resolve) => {
      stage.measureInWindow((left, top, width, height) => resolve({ left, top, width, height }));
    });
    void Promise.all([
      stageRect,
      measureKidNavItem("/snapshots"),
      AccessibilityInfo.isReduceMotionEnabled().catch(() => false),
    ]).then(([startRect, navItem, isReducedMotion]) => {
      const target = snapshotFlashTarget(navItem, Dimensions.get("window"));
      flashIdRef.current = showSnapshotFlash({ image, startRect, target, isReducedMotion });
    });
  }, []);

  // Like the web's flash (part of the game view), it goes when the view goes.
  useEffect(
    () => () => {
      if (flashIdRef.current !== null) clearSnapshotFlash(flashIdRef.current);
    },
    [],
  );

  // The view around the companion: sandbox access, the snapshot flows (with
  // the flash), the error banner and the kid-facing failure texts.
  useEffect(() => {
    companion.setHost({
      sandbox: () => sandboxRef.current,
      saveSnapshot: (requestedTitle) => playSession.saveSnapshot({ requestedTitle, onCaptured: triggerSnapshotFlash }),
      shareSnapshot: (friendName, requestedTitle) =>
        playSession.shareSnapshot({ friendName, requestedTitle, onCaptured: triggerSnapshotFlash }),
      onGameError: setGameError,
      messages: {
        noImageModel: () => t("noImageModel"),
        drawingFailed: () => t("drawingFailed"),
        noThinkingModel: () => t("noThinkingModel"),
        textGenerationFailed: () => t("textGenerationFailed"),
        snapshotSaveFailed: () => t("snapshotSaveFailed"),
        snapshotShareFailed: () => t("snapshotShareFailed"),
        sandboxNotReady: () => t("sandboxNotReady"),
      },
    });
  }, [companion, playSession, triggerSnapshotFlash, t]);

  // dodi's commands (voice tool calls, text markers) and its snapshot requests.
  useEffect(() => {
    setOnRunCommands(companion.runCommands);
    setOnRequestSnapshot(requestSnapshot);
    return () => {
      setOnRunCommands(null);
      setOnRequestSnapshot(null);
    };
  }, [companion, requestSnapshot, setOnRunCommands, setOnRequestSnapshot]);

  // ── Title-bar photo button (the button variant of `save_snapshot`) ─────
  // Safe without a pending voice tool call: the release no-ops then.
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);
  const handlePhotoButton = useCallback(async () => {
    if (isSavingSnapshot) return;
    setIsSavingSnapshot(true);
    try {
      await companion.saveSnapshot();
    } finally {
      setIsSavingSnapshot(false);
    }
  }, [isSavingSnapshot, companion]);

  const actions = isSnapshotSession ? undefined : (
    <View className={a.row}>
      <KidButton
        variant="ghost"
        size="none"
        onPress={() => void handlePhotoButton()}
        disabled={isSavingSnapshot || !autosave.checked}
        accessibilityLabel={t("snapshotButton")}
        hitSlop={4}
        className={cn(a.photo, "active:bg-primary-soft")}
        style={kidShadowStyle("sm")}
      >
        <Icon name="camera" size={a.icon.size} stroke={a.icon.stroke} color="ink-2" />
        <KidText className={a.photoText}>{t("snapshotButton")}</KidText>
      </KidButton>
      <View className={a.divider} />
      <KidButton
        variant="icon"
        size="none"
        onPress={resetGame}
        disabled={!autosave.checked}
        accessibilityLabel={t("resetGame")}
        hitSlop={4}
        className={cn(a.reset, "active:bg-danger-soft")}
        style={kidShadowStyle("sm")}
      >
        <Icon name="delete" size={a.icon.size} stroke={a.icon.stroke} color="danger" />
      </KidButton>
    </View>
  );

  return (
    <View className="relative flex-1">
      <GameViewShell
        backHref={snapshot ? "/snapshots" : "/games"}
        backLabel={snapshot ? tSnapshots("title") : t("title")}
        title={title}
        action={actions}
      >
        {gameError ? (
          <View className={a.error} accessibilityRole="alert">
            <KidText className={a.errorText}>
              {t("gameCommandFailedLabel")}: {gameError}
            </KidText>
          </View>
        ) : null}

        {/* The stage area: what is left above the footer menu. It is measured,
            and the stage is fitted into it and centred. */}
        <ScrollView
          className="flex-1"
          contentContainerClassName="items-center"
          onLayout={handleStageAreaLayout}
          scrollEnabled={isStageScrollable}
          showsVerticalScrollIndicator={isStageScrollable}
          bounces={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* The stage mounts only after the autosave slot was checked, so the
              sandbox init already carries the restored state, and after the
              area was measured, so the sandbox starts at its final size. */}
          {autosave.checked && stageBox && stageSize ? (
            // Exactly as wide as the stage card: the snapshot flash starts
            // from this view's rect, and the reward reveal covers it.
            <View ref={stageRef} collapsable={false} style={{ width: stageSize.width }}>
              <GameStage
                key={resetNonce}
                fit={stageBox}
                sandboxRef={sandboxRef}
                gameId={gameId}
                codeBundle={codeBundle}
                goal={goal}
                savedState={snapshot?.savedState ?? autosave.savedState}
                locale={locale}
                milestones={autosave.milestones}
                onStateChange={handleStateChange}
                onCommandResult={handleStateChange}
                onProgress={playSession.handleProgress}
                onMessage={playSession.handleMessage}
              />
              {reward ? <RewardReveal kidId={kidId} reward={reward} onClose={() => setReward(null)} /> : null}
            </View>
          ) : null}
        </ScrollView>
      </GameViewShell>
    </View>
  );
}
