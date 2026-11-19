"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";

import { customAssetRef } from "@dodi/character/character-catalog";
import { lookWithReward, rewardNameIn, wearReward, type RewardInfo } from "@dodi/client-state/game-rewards";
import { rewardReveal as r } from "@dodi/ui-recipes";

import { KidButton } from "@/components/kid/kid-button";
import { Icon } from "@/components/shared/icon";
import { useAccessoryThumbnails } from "@/hooks/use-accessory-thumbnails";
import { clientState } from "@/lib/client-state";
import { companionFlowDeps } from "@/lib/companion-flow-deps";
import { cn } from "@/lib/utils";
import { useCompanionStageStore } from "@/stores/companion-stage-store";
import { useKidStore } from "@/stores/kid-store";

/**
 * A reached milestone gave a reward: the companion on screen tries it on (the
 * Playground's preview look) while this card shows and names it, with "Put it
 * on" and "Later". Covers the game stage only. Mobile: components/kid-games/reward-reveal.
 */
export function RewardReveal({ kidId, reward, onClose }: { kidId: string; reward: RewardInfo; onClose: () => void }) {
  const t = useTranslations("games");
  const locale = useLocale();
  const kid = useKidStore((s) => s.byId[kidId] ?? null);
  const setPreviewLook = useCompanionStageStore((s) => s.setPreviewLook);
  const [isWearing, setIsWearing] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const wearRef = useRef<HTMLButtonElement>(null);
  const name = rewardNameIn(reward, locale);
  // The reward's picture, drawn from its own 3D file like the Look panel's tiles.
  const ref = customAssetRef(reward.assetId);
  const pictures = useAccessoryThumbnails(
    useMemo(() => [{ ref, version: reward.updatedAt }], [ref, reward.updatedAt]),
    useMemo(
      () => new Map(reward.socket ? [[reward.assetId, reward.socket]] : []),
      [reward.assetId, reward.socket],
    ),
  );
  const picture = pictures[ref];

  // Try it on while the card shows; the saved look comes back on close.
  useEffect(() => {
    if (!kid) return;
    setPreviewLook(lookWithReward(kid, reward, clientState.characterAssets.getState().assets));
    return () => setPreviewLook(null);
  }, [kid, reward, setPreviewLook]);

  useEffect(() => wearRef.current?.focus(), []);

  async function wear() {
    setIsWearing(true);
    setHasFailed(false);
    try {
      await wearReward({ ...companionFlowDeps(), characterAssets: clientState.characterAssets }, kidId, reward);
      onClose();
    } catch {
      setHasFailed(true);
      setIsWearing(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("rewardDialogLabel", { name })}
      className={cn(r.backdrop, r.webBackdrop)}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className={cn(r.card, r.webCard)}>
        {picture === null ? (
          <div className={cn(r.icon, r.webIcon)} aria-hidden>
            <Icon name="sparkles" size={32} />
          </div>
        ) : (
          <div className={cn(r.picture, r.webPicture)} aria-hidden>
            {picture ? (
              // A data URL drawn on this device: nothing for next/image to optimize.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={picture} alt="" draggable={false} className={cn(r.pictureImage, r.webPictureImage)} />
            ) : (
              <span className={cn(r.pictureLoading, r.webPictureLoading)} />
            )}
          </div>
        )}
        <p className={r.title}>{t("rewardTitle")}</p>
        <p className={r.body}>{t("rewardBody", { name })}</p>
        {hasFailed ? (
          <p className={r.error} role="alert">
            {t("rewardWearFailed")}
          </p>
        ) : null}
        <div className={cn(r.actions, r.webActions)}>
          <KidButton variant="ghost" className={r.action} onClick={onClose} disabled={isWearing}>
            {t("rewardLater")}
          </KidButton>
          <KidButton ref={wearRef} className={r.action} onClick={() => void wear()} disabled={isWearing}>
            {isWearing ? t("rewardWearing") : t("rewardWear")}
          </KidButton>
        </div>
      </div>
    </div>
  );
}
