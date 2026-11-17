"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

import { customAssetRef } from "@dodi/character/character-catalog";
import {
  assetNameIn,
  customSocketsOf,
  rewardAssetOptions,
  type CharacterAssetEntry,
} from "@dodi/client-state/character-asset-store";
import type { Milestones } from "@dodi/games/milestones";
import { milestonesByReward, setMilestoneReward, withMilestoneReward } from "@dodi/studio/studio-milestones";
import { milestoneRewards as m, studioSettings } from "@dodi/ui-recipes";

import { Icon } from "@/components/shared/icon";
import { useAccessoryThumbnails } from "@/hooks/use-accessory-thumbnails";
import { webStudioEditorPorts } from "@/lib/games/studio-ports";
import { cn } from "@/lib/utils";
import { useCharacterAssetStore } from "@/stores/character-asset-store";

/** `YYYY-MM-DD` as a short local date ("1 Dec"), read as a calendar day (no time zone shift). */
function formatDay(day: string, locale: string): string {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, mo - 1, d).toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/** A picture from the device's own renderer: a data URL, nothing for next/image to optimize. */
function Picture({ src, className }: { src: string; className: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" draggable={false} className={className} />;
}

interface MilestoneRewardsProps {
  gameId: string | null;
  milestones: Milestones | null;
  /** A build is running: it will write the milestones itself. */
  isLocked: boolean;
  /** The studio's game adopts the change (optimistically, and back on a failed save). */
  onChange: (milestones: Milestones) => void;
}

/**
 * Studio settings: the game's milestones, each with the reward it gives. The
 * parent picks or clears a reward from the family's reward accessories
 * (picture tiles); the pick is saved right away, sealed. Keys and dates are
 * the game's own and change through the chat. Mobile: components/studio/milestone-rewards.
 */
export function MilestoneRewards({ gameId, milestones, isLocked, onChange }: MilestoneRewardsProps) {
  const t = useTranslations("gameStudio");
  const locale = useLocale();
  const assets = useCharacterAssetStore((s) => s.assets);
  const load = useCharacterAssetStore((s) => s.load);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const hasMilestones = Boolean(milestones?.items.length);

  useEffect(() => {
    if (hasMilestones) void load().catch(() => {});
  }, [hasMilestones, load]);

  // The family's own reward accessories: the only things a game may give.
  const rewards = useMemo(() => {
    const byId = new Map((assets ?? []).map((asset) => [asset.id, asset] as const));
    return rewardAssetOptions(assets ?? []).flatMap((option): CharacterAssetEntry[] => {
      const asset = byId.get(option.id);
      return asset ? [asset] : [];
    });
  }, [assets]);
  const sockets = useMemo(() => customSocketsOf(rewards), [rewards]);
  const pictures = useAccessoryThumbnails(
    useMemo(() => rewards.map((asset) => ({ ref: customAssetRef(asset.id), version: asset.updatedAt })), [rewards]),
    sockets,
  );

  if (!milestones || !hasMilestones) return null;
  const usedAt = milestonesByReward(milestones);
  const labelOf = (key: string): string => milestones.items.find((item) => item.key === key)?.label ?? key;
  const isBusy = isLocked || savingKey !== null || !gameId;

  async function pick(key: string, reward: string | null): Promise<void> {
    if (!milestones || !gameId) return;
    const next = withMilestoneReward(milestones, key, reward);
    setOpenKey(null);
    if (next === milestones) return;
    setHasFailed(false);
    setSavingKey(key);
    onChange(next);
    try {
      await setMilestoneReward(webStudioEditorPorts(), gameId, milestones, { key, reward }, rewards);
    } catch {
      onChange(milestones);
      setHasFailed(true);
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className={cn(m.root, m.webRoot)}>
      <div className={cn(studioSettings.labelRow, studioSettings.webLabelRow)}>
        <span className={studioSettings.label}>{t("milestonesTitle")}</span>
      </div>
      <p className={studioSettings.hint}>{t("milestonesHint")}</p>
      {assets && rewards.length === 0 ? <p className={m.note}>{t("milestoneNoRewardsYet")}</p> : null}
      {isLocked ? <p className={m.note}>{t("milestonesLockedWhileBuilding")}</p> : null}
      <ul className={cn(m.list, m.webList)}>
        {milestones.items.map((item) => {
          const label = item.label ?? item.key;
          const asset = item.reward ? rewards.find((a) => a.id === item.reward) : undefined;
          const picture = asset ? pictures[customAssetRef(asset.id)] : undefined;
          const isOpen = openKey === item.key;
          const rewardText = !item.reward
            ? t("milestoneNoReward")
            : asset
              ? assetNameIn(asset, locale)
              : assets
                ? t("milestoneRewardMissing")
                : "";
          return (
            <li key={item.key}>
              <div className={cn(m.row, m.webRow)}>
                <div className={m.main}>
                  <p className={cn(m.label, m.webLabel)}>{label}</p>
                  <p className={m.date}>
                    {item.availableOn
                      ? t("milestoneFrom", { date: formatDay(item.availableOn, locale) })
                      : t("milestoneAlways")}
                  </p>
                </div>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={t("milestoneChooseReward", { label, reward: rewardText })}
                  disabled={isBusy}
                  className={cn(m.pick, m.webPick, isOpen && m.pickOpen)}
                  onClick={() => setOpenKey(isOpen ? null : item.key)}
                >
                  {picture ? <Picture src={picture} className={cn(m.pickThumb, m.webPickThumb)} /> : null}
                  <span
                    className={cn(
                      !item.reward ? m.pickTextNone : asset ? m.pickText : m.pickTextMissing,
                      m.webPickText,
                    )}
                  >
                    {rewardText}
                  </span>
                  <Icon
                    name={savingKey === item.key ? "loading" : isOpen ? "chevron_up" : "chevron_down"}
                    size={14}
                    className={savingKey === item.key ? "animate-spin motion-reduce:animate-none" : undefined}
                  />
                </button>
              </div>
              {isOpen ? (
                <div className={cn(m.picker, m.webPicker)} role="group" aria-label={t("milestoneRewardsFor", { label })}>
                  <button
                    type="button"
                    aria-pressed={!item.reward}
                    className={cn(m.tile, m.webTile)}
                    onClick={() => void pick(item.key, null)}
                  >
                    <span className={cn(m.tileBox, m.webTileBox, !item.reward && m.tileBoxSelected)}>
                      <Icon name="ban" size={22} className="text-faint" />
                    </span>
                    <span className={cn(m.tileName, m.webTileName)}>{t("milestoneNoReward")}</span>
                  </button>
                  {rewards.map((option) => {
                    const name = assetNameIn(option, locale);
                    const optionPicture = pictures[customAssetRef(option.id)];
                    const isSelected = item.reward === option.id;
                    const elsewhere = (usedAt.get(option.id) ?? []).filter((key) => key !== item.key);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={isSelected}
                        aria-label={name}
                        title={name}
                        className={cn(m.tile, m.webTile)}
                        onClick={() => void pick(item.key, option.id)}
                      >
                        <span className={cn(m.tileBox, m.webTileBox, isSelected && m.tileBoxSelected)}>
                          {optionPicture ? (
                            <Picture src={optionPicture} className={cn(m.tileImage, m.webTileImage)} />
                          ) : optionPicture === null ? (
                            <span className={m.tileFallback}>{name}</span>
                          ) : (
                            <span className={cn(m.tileLoading, m.webTileLoading)} />
                          )}
                        </span>
                        {optionPicture === null ? null : (
                          <span className={cn(m.tileName, m.webTileName)} aria-hidden>
                            {name}
                          </span>
                        )}
                        {elsewhere.length > 0 ? (
                          <span className={cn(m.tileUsed, m.webTileUsed)}>
                            {t("milestoneUsedAt", { label: labelOf(elsewhere[0]!) })}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {hasFailed ? (
        <p className={m.error} role="alert">
          {t("milestoneSaveFailed")}
        </p>
      ) : null}
    </div>
  );
}
