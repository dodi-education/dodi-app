import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, View } from "react-native";
import { useLocale, useTranslations } from "use-intl";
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

import { mobileStudioEditorPorts as editorPorts } from "@/adapters/studio-ports";
import { Icon, Text } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useCharacterAssetStore } from "@/lib/client-state";
import { useAccessoryThumbnails } from "@/lib/use-accessory-thumbnails";

/** `YYYY-MM-DD` as a short local date ("1 Dec"), read as a calendar day (no time zone shift). */
function formatDay(day: string, locale: string): string {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, mo - 1, d).toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/** A picture from the device's own renderer (a data URI); decorative, the control carries the name. */
function Picture({ uri, className }: { uri: string; className: string }) {
  return (
    <Image
      source={{ uri }}
      resizeMode="contain"
      className={className}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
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
 * the game's own and change through the chat. Web: components/parent/games/milestone-rewards.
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
      await setMilestoneReward(editorPorts, gameId, milestones, { key, reward }, rewards);
    } catch {
      onChange(milestones);
      setHasFailed(true);
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <View className={m.root}>
      <View className={studioSettings.labelRow}>
        <Text className={studioSettings.label}>{t("milestonesTitle")}</Text>
      </View>
      <Text className={studioSettings.hint}>{t("milestonesHint")}</Text>
      {assets && rewards.length === 0 ? <Text className={m.note}>{t("milestoneNoRewardsYet")}</Text> : null}
      {isLocked ? <Text className={m.note}>{t("milestonesLockedWhileBuilding")}</Text> : null}
      <View className={m.list}>
        {milestones.items.map((item, index) => {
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
            <View key={item.key} className={cn(index > 0 && "border-t border-border")}>
              <View className={m.row}>
                <View className={m.main}>
                  <Text className={m.label} numberOfLines={1}>
                    {label}
                  </Text>
                  <Text className={m.date}>
                    {item.availableOn
                      ? t("milestoneFrom", { date: formatDay(item.availableOn, locale) })
                      : t("milestoneAlways")}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isOpen, disabled: isBusy }}
                  accessibilityLabel={t("milestoneChooseReward", { label, reward: rewardText })}
                  disabled={isBusy}
                  className={cn(m.pick, isOpen && m.pickOpen, isBusy && "opacity-60")}
                  onPress={() => setOpenKey(isOpen ? null : item.key)}
                >
                  {picture ? <Picture uri={picture} className={m.pickThumb} /> : null}
                  <Text
                    className={cn("shrink", !item.reward ? m.pickTextNone : asset ? m.pickText : m.pickTextMissing)}
                    numberOfLines={1}
                  >
                    {rewardText}
                  </Text>
                  {savingKey === item.key ? (
                    <ActivityIndicator size="small" />
                  ) : (
                    <Icon name="chevron_down" size={14} color="muted-foreground" />
                  )}
                </Pressable>
              </View>
              {isOpen ? (
                <View className={m.picker} accessibilityLabel={t("milestoneRewardsFor", { label })}>
                  <Pressable
                    accessibilityRole="togglebutton"
                    accessibilityState={{ selected: !item.reward }}
                    accessibilityLabel={t("milestoneNoReward")}
                    className={m.tile}
                    onPress={() => void pick(item.key, null)}
                  >
                    <View className={cn(m.tileBox, !item.reward && m.tileBoxSelected)}>
                      <Icon name="ban" size={22} color="faint" />
                    </View>
                    <Text className={m.tileName} numberOfLines={1}>
                      {t("milestoneNoReward")}
                    </Text>
                  </Pressable>
                  {rewards.map((option) => {
                    const name = assetNameIn(option, locale);
                    const optionPicture = pictures[customAssetRef(option.id)];
                    const isSelected = item.reward === option.id;
                    const elsewhere = (usedAt.get(option.id) ?? []).filter((key) => key !== item.key);
                    return (
                      <Pressable
                        key={option.id}
                        accessibilityRole="togglebutton"
                        accessibilityState={{ selected: isSelected }}
                        accessibilityLabel={name}
                        className={m.tile}
                        onPress={() => void pick(item.key, option.id)}
                      >
                        <View className={cn(m.tileBox, isSelected && m.tileBoxSelected)}>
                          {optionPicture ? (
                            <Picture uri={optionPicture} className={m.tileImage} />
                          ) : optionPicture === null ? (
                            <Text className={m.tileFallback} numberOfLines={3}>
                              {name}
                            </Text>
                          ) : (
                            <View className={m.tileLoading} />
                          )}
                        </View>
                        {optionPicture === null ? null : (
                          <Text className={m.tileName} numberOfLines={1}>
                            {name}
                          </Text>
                        )}
                        {elsewhere.length > 0 ? (
                          <Text className={m.tileUsed} numberOfLines={1}>
                            {t("milestoneUsedAt", { label: labelOf(elsewhere[0]!) })}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
      {hasFailed ? (
        <Text className={m.error} accessibilityRole="alert">
          {t("milestoneSaveFailed")}
        </Text>
      ) : null}
    </View>
  );
}
