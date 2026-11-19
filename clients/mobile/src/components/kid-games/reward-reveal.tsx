import { useEffect, useMemo, useState } from "react";
import { Image, View } from "react-native";
import { useLocale, useTranslations } from "use-intl";
import { customAssetRef } from "@dodi/character/character-catalog";
import { lookWithReward, rewardNameIn, wearReward, type RewardInfo } from "@dodi/client-state/game-rewards";
import { rewardReveal as r } from "@dodi/ui-recipes";

import { KidButton } from "@/components/kid/kid-button";
import { kidShadowStyle } from "@/components/kid/kid-shadow";
import { KidText } from "@/components/kid/kid-text";
import { Icon } from "@/components/ui";
import { clientState, useCompanionStageStore, useKidStore } from "@/lib/client-state";
import { companionFlowDeps } from "@/lib/companion-flow-deps";
import { useAccessoryThumbnails } from "@/lib/use-accessory-thumbnails";

/**
 * A reached milestone gave a reward: the companion tries it on (the
 * Playground's preview look) while this card shows and names it, with "Put it
 * on" and "Later". Covers the game stage only. Web: components/games/reward-reveal.
 */
export function RewardReveal({ kidId, reward, onClose }: { kidId: string; reward: RewardInfo; onClose: () => void }) {
  const t = useTranslations("games");
  const locale = useLocale();
  const kid = useKidStore((s) => s.byId[kidId] ?? null);
  const setPreviewLook = useCompanionStageStore((s) => s.setPreviewLook);
  const [isWearing, setIsWearing] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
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

  async function wear(): Promise<void> {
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
    <View
      className={r.backdrop}
      accessibilityViewIsModal
      accessibilityLabel={t("rewardDialogLabel", { name })}
      onAccessibilityEscape={onClose}
    >
      <View className={r.card} style={kidShadowStyle("lg")}>
        {picture === null ? (
          <View className={r.icon} importantForAccessibility="no-hide-descendants">
            <Icon name="sparkles" size={32} color="primary" />
          </View>
        ) : (
          <View className={r.picture} importantForAccessibility="no-hide-descendants">
            {picture ? (
              <Image source={{ uri: picture }} resizeMode="contain" className={r.pictureImage} />
            ) : (
              <View className={r.pictureLoading} />
            )}
          </View>
        )}
        <KidText className={r.title} accessibilityRole="header">
          {t("rewardTitle")}
        </KidText>
        <KidText className={r.body}>{t("rewardBody", { name })}</KidText>
        {hasFailed ? (
          <KidText className={r.error} accessibilityRole="alert">
            {t("rewardWearFailed")}
          </KidText>
        ) : null}
        <View className={r.actions}>
          <KidButton variant="ghost" className={r.action} onPress={onClose} disabled={isWearing}>
            {t("rewardLater")}
          </KidButton>
          <KidButton className={r.action} onPress={() => void wear()} disabled={isWearing}>
            {isWearing ? t("rewardWearing") : t("rewardWear")}
          </KidButton>
        </View>
      </View>
    </View>
  );
}
