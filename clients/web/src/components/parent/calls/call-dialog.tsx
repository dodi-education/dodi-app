"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { Icon } from "@/components/shared/icon";
import { Button } from "@/components/ui/button";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { cn } from "@/lib/utils";
import { endCallOnPageHide, useOutgoingCallStore } from "@/stores/outgoing-call-store";
import { useStudioBuild } from "@/stores/studio-build-store";
import { isCallUnderWay, type CallEndReason, type OutgoingCallPhase } from "@dodi/calls/outgoing-call";
import { call as callRecipe } from "@dodi/ui-recipes";

const ENDED_KEYS: Record<CallEndReason, string> = {
  declined: "endedDeclined",
  not_reachable: "endedNotReachable",
  no_answer: "endedNoAnswer",
  hung_up: "endedHungUp",
  busy: "endedBusy",
  microphone: "endedMicrophone",
  unsupported: "endedUnsupported",
  failed: "endedFailed",
};

/** Reasons that are a problem to solve, not just how the call went. */
const PROBLEMS: ReadonlySet<CallEndReason> = new Set(["busy", "microphone", "unsupported", "failed"]);

const WAITING_KEYS: Partial<Record<OutgoingCallPhase, string>> = {
  starting: "starting",
  ringing: "ringing",
  connecting: "connecting",
};

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Seconds since `since`, ticking once a second; 0 while there is no start. */
function useElapsedSeconds(since: number | null): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const tick = (): void => setElapsed(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [since]);
  return since === null ? 0 : elapsed;
}

/**
 * The card of a call a parent placed to a dodi device: who is called, how the
 * call stands, mute and hang up. It is docked over the page and not modal, so
 * the parent can keep using the app; the call itself lives in the store.
 * Mounted once for all parent pages (see the parent layout).
 */
export function CallDialog(): React.ReactNode {
  const t = useTranslations("calls");
  const phase = useOutgoingCallStore((s) => s.phase);
  const target = useOutgoingCallStore((s) => s.target);
  const reason = useOutgoingCallStore((s) => s.reason);
  const isMuted = useOutgoingCallStore((s) => s.isMuted);
  const connectedAt = useOutgoingCallStore((s) => s.connectedAt);
  const isUnderWay = isCallUnderWay(phase);
  const elapsed = useElapsedSeconds(phase === "connected" ? connectedAt : null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isShown = phase !== "idle" && target !== null;
  const isBuilding = useStudioBuild((s) => s.active !== null);

  // A long call must not let the screen (and with it the tab) go to sleep.
  useWakeLock(isUnderWay);

  useEffect(() => {
    if (!isUnderWay) return;
    window.addEventListener("pagehide", endCallOnPageHide);
    return () => window.removeEventListener("pagehide", endCallOnPageHide);
  }, [isUnderWay]);

  // The card appears away from where the parent tapped "Call": bring keyboard and screen reader users to it.
  useEffect(() => {
    if (isShown) panelRef.current?.focus();
  }, [isShown]);

  if (!isShown) return null;

  const { hangUp, setMuted, dismiss } = useOutgoingCallStore.getState();
  const waitingKey = WAITING_KEYS[phase];
  const isProblem = phase === "ended" && reason !== null && PROBLEMS.has(reason);
  const status =
    phase === "connected"
      ? t("connected")
      : phase === "ended"
        ? t(ENDED_KEYS[reason ?? "failed"])
        : waitingKey
          ? t(waitingKey)
          : "";

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={t("panelLabel", { name: target.name })}
      tabIndex={-1}
      className={cn(
        callRecipe.panel,
        callRecipe.webPanel,
        isBuilding ? callRecipe.webPanelRaised : callRecipe.webPanelBottom,
      )}
    >
      <div className={cn("flex", callRecipe.header)}>
        <div
          className={cn(
            callRecipe.icon,
            callRecipe.webIcon,
            phase === "ringing" && "motion-safe:animate-pulse",
          )}
        >
          <Icon name={phase === "ended" ? "phone_off" : "phone"} size={16} />
        </div>
        <div className={cn("flex flex-col", callRecipe.body)}>
          <p className={callRecipe.title}>{target.name}</p>
          {/* Read out when the call's state changes; the running time below is not. */}
          <p role="status" className={isProblem ? callRecipe.problem : callRecipe.status}>
            {status}
          </p>
          {phase === "connected" ? (
            <p className={callRecipe.status} aria-label={t("duration", { time: formatDuration(elapsed) })}>
              <span aria-hidden="true" className="tabular-nums">
                {formatDuration(elapsed)}
              </span>
            </p>
          ) : null}
        </div>
      </div>
      {isUnderWay ? (
        <p className={cn("flex", callRecipe.note)}>
          <Icon name="lock" size={12} />
          {t("encrypted")}
        </p>
      ) : null}
      <div className={cn("flex", callRecipe.actions)}>
        {isUnderWay ? (
          <>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={t(isMuted ? "unmute" : "mute")}
              aria-pressed={isMuted}
              onClick={() => void setMuted(!isMuted)}
            >
              <Icon name={isMuted ? "mic_off" : "mic_on"} size={18} />
            </Button>
            <Button
              variant="destructive"
              className="min-h-11"
              aria-label={phase === "connected" ? undefined : t("cancelCall")}
              onClick={() => void hangUp()}
            >
              <Icon name="phone_off" size={16} />
              {t(phase === "connected" ? "hangUp" : "cancel")}
            </Button>
          </>
        ) : (
          <Button variant="outline" className="min-h-11" onClick={dismiss}>
            {t("close")}
          </Button>
        )}
      </div>
    </div>
  );
}
