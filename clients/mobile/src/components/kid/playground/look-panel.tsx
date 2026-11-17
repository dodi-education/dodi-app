import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, TextInput, View } from "react-native";
import { useLocale, useTranslations } from "use-intl";
import {
  ACCESSORIES,
  ACCESSORY_LIST,
  CHARACTER_MODELS,
  COLOR_SWATCHES,
  accessoriesBySocket,
  characterModelFor,
  customAssetRef,
  type AccessoryRef,
  type CharacterModelRef,
} from "@dodi/character/character-catalog";
import { defaultLook, withAccessoryToggled } from "@dodi/character/character-look";
import { assetNameIn, assetsForKid, customSocketsOf } from "@dodi/client-state/character-asset-store";
import { COMPANION_NAME_MAX_LENGTH, renameCompanion } from "@dodi/client-state/companions";
import { input as inputRecipe, playground as p } from "@dodi/ui-recipes";

import { KidText } from "@/components/kid/kid-text";
import { Icon } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useCharacterAssetStore } from "@/lib/client-state";
import { companionFlowDeps } from "@/lib/companion-flow-deps";
import { fontFamilyFor } from "@/lib/fonts";
import { useAccessoryThumbnails } from "@/lib/use-accessory-thumbnails";
import { useActiveCompanion } from "@/lib/use-active-companion";

import { PlaygroundChip } from "./chip";
import { useLookEditor } from "./use-look-editor";

const KID_ACCESSORIES = ACCESSORY_LIST.filter((name) => ACCESSORIES[name].isKidSelectable);
const MODELS = Object.values(CHARACTER_MODELS);
const INPUT_CLASSES = cn(p.input, "font-kid");

/** One pickable accessory: a catalog one, one of the family's own, or a reward the kid unlocked. */
interface AccessoryItem {
  ref: AccessoryRef;
  label: string;
  socket: string | null;
  /** Custom accessories: the file's version (a replaced file gets a new picture). */
  version?: string;
}

/** The companion's name, saved when the field is left. Remounts per companion. */
function NameField({
  kidId,
  companionId,
  saved,
  placeholder,
}: {
  kidId: string;
  companionId: string;
  saved: string;
  placeholder: string;
}) {
  const t = useTranslations("playground");
  const [draft, setDraft] = useState(saved);
  function save(): void {
    if (draft.trim() === saved) return;
    void renameCompanion(companionFlowDeps(), kidId, companionId, draft).catch(() => setDraft(saved));
  }
  return (
    <View className={p.section}>
      <KidText className={p.label}>{t("name")}</KidText>
      <TextInput
        value={draft}
        placeholder={placeholder}
        placeholderTextColor={inputRecipe.placeholderColor}
        maxLength={COMPANION_NAME_MAX_LENGTH}
        onChangeText={setDraft}
        onBlur={save}
        onSubmitEditing={save}
        returnKeyType="done"
        accessibilityLabel={t("name")}
        className={INPUT_CLASSES}
        style={{ fontFamily: fontFamilyFor(INPUT_CLASSES) }}
      />
    </View>
  );
}

/**
 * The name, colours (one part at a time), accessories as picture tiles per
 * slot, and the avatar (when allowed). Web: components/kid/playground/look-panel.
 */
export function LookPanel() {
  const t = useTranslations("playground");
  const locale = useLocale();
  const { kid, companion, name } = useActiveCompanion();
  const { look, change, status } = useLookEditor();
  const model = characterModelFor(look.model);
  // The family's own avatars and accessories (from the dodi CLI), after the catalog's.
  const assets = useCharacterAssetStore((s) => s.assets);
  const loadAssets = useCharacterAssetStore((s) => s.load);
  useEffect(() => {
    void loadAssets().catch(() => {});
  }, [loadAssets]);
  // Rewards only once this kid won them (a sibling's stay hidden).
  const kidAssets = useMemo(() => assetsForKid(assets, kid?.unlocked_assets), [assets, kid?.unlocked_assets]);
  const customAvatars = (kidAssets ?? []).filter((a) => a.kind === "avatar");
  // Catalog accessories, then the family's own and the kid's rewards, one row per slot.
  const accessoryGroups = useMemo(() => {
    const sockets = customSocketsOf(kidAssets);
    const items: AccessoryItem[] = [
      ...KID_ACCESSORIES.map((accessory) => ({
        ref: accessory as AccessoryRef,
        label: t(`accessoryNames.${ACCESSORIES[accessory].labelKey}`),
        socket: ACCESSORIES[accessory].socket,
      })),
      ...(kidAssets ?? [])
        .filter((a) => a.kind === "accessory")
        .map((asset) => ({
          ref: customAssetRef(asset.id),
          label: assetNameIn(asset, locale),
          socket: sockets.get(asset.id) ?? null,
          version: asset.updatedAt,
        })),
    ];
    return accessoriesBySocket(items, (item) => item.socket);
  }, [kidAssets, locale, t]);
  // Each accessory's picture, drawn from its own 3D file (kids pick what they see).
  const customSockets = useMemo(() => customSocketsOf(kidAssets), [kidAssets]);
  const pictures = useAccessoryThumbnails(
    useMemo(() => accessoryGroups.flatMap((group) => group.items), [accessoryGroups]),
    customSockets,
  );
  // Colours: one part at a time (the tabs show each part's current colour).
  const [partIndex, setPartIndex] = useState(0);
  const parts = model.customizable;
  const part = parts[Math.min(partIndex, parts.length - 1)];
  const colorOf = (item: (typeof parts)[number]): string | undefined => look.colors[item.material] ?? item.defaultBase;

  function setColor(material: string, base: string): void {
    change({ ...look, colors: { ...look.colors, [material]: base } });
  }

  function toggleAccessory(accessory: AccessoryRef): void {
    // One accessory per socket: a new hat replaces the old one.
    change(withAccessoryToggled(look, accessory, customSockets));
  }

  function setModel(id: CharacterModelRef): void {
    if (id !== look.model) change({ ...defaultLook(id), accessories: look.accessories });
  }

  return (
    <>
      {kid && companion ? (
        <NameField
          key={`${companion.id}:${companion.name ?? ""}`}
          kidId={kid.id}
          companionId={companion.id}
          saved={companion.name ?? ""}
          placeholder={name}
        />
      ) : null}

      {part ? (
        <View className={p.section}>
          <KidText className={p.label}>{t("colors")}</KidText>
          {parts.length > 1 ? (
            <View className={p.partTabs} accessibilityRole="tablist" accessibilityLabel={t("colors")}>
              {parts.map((item, index) => {
                const isActive = item === part;
                return (
                  <Pressable
                    key={item.material}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isActive }}
                    accessibilityLabel={t(`parts.${item.labelKey}`)}
                    className={cn(p.partTab, isActive && p.partTabActive)}
                    onPress={() => setPartIndex(index)}
                  >
                    {/* The part's current colour (data from the look, not a theme colour). */}
                    <View className={p.partDot} style={{ backgroundColor: colorOf(item) }} />
                    <KidText className={cn(p.partText, isActive && p.partTextActive)} numberOfLines={2}>
                      {t(`parts.${item.labelKey}`)}
                    </KidText>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <View
            className={p.row}
            accessibilityRole="radiogroup"
            accessibilityLabel={t("colorFor", { part: t(`parts.${part.labelKey}`) })}
          >
            {COLOR_SWATCHES.map((swatch) => {
              const isSelected = colorOf(part) === swatch.base;
              return (
                <Pressable
                  key={swatch.base}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: isSelected }}
                  accessibilityLabel={swatch.base}
                  className={cn(p.swatch, isSelected && p.swatchSelected, "active:scale-95")}
                  // The catalog's swatch color (data from @dodi/character, not a theme color).
                  style={{ backgroundColor: swatch.base }}
                  onPress={() => setColor(part.material, swatch.base)}
                />
              );
            })}
          </View>
        </View>
      ) : null}

      <View className={p.section}>
        <KidText className={p.label}>{t("accessories")}</KidText>
        {accessoryGroups.map((group) => {
          const slotLabel = t(`slots.${group.socket ?? "other"}`);
          return (
            <View key={group.socket ?? "other"} className={p.section} accessibilityLabel={slotLabel}>
              <KidText className={p.hint}>{slotLabel}</KidText>
              <View className={p.items}>
                {group.items.map((item) => {
                  const isWorn = look.accessories.includes(item.ref);
                  const picture = pictures[item.ref];
                  return (
                    <Pressable
                      key={item.ref}
                      accessibilityRole="togglebutton"
                      accessibilityState={{ selected: isWorn }}
                      accessibilityLabel={item.label}
                      className={p.item}
                      onPress={() => toggleAccessory(item.ref)}
                    >
                      <View className={cn(p.itemBox, isWorn && p.itemBoxSelected)}>
                        {picture ? (
                          <Image
                            source={{ uri: picture }}
                            resizeMode="contain"
                            className={cn(p.itemImage, "rounded-xl")}
                            accessibilityElementsHidden
                            importantForAccessibility="no"
                          />
                        ) : picture === null ? (
                          <KidText className={p.itemFallback} numberOfLines={3}>
                            {item.label}
                          </KidText>
                        ) : (
                          <View className={p.itemLoading} />
                        )}
                        {isWorn ? (
                          <View className={p.itemBadge}>
                            <Icon name="check" size={p.itemBadgeIcon} stroke={3} color="primary-foreground" />
                          </View>
                        ) : null}
                      </View>
                      {picture === null ? null : (
                        <KidText
                          className={p.itemName}
                          numberOfLines={1}
                          accessibilityElementsHidden
                          importantForAccessibility="no"
                        >
                          {item.label}
                        </KidText>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })}
      </View>

      {kid?.can_change_companion_avatar && MODELS.length + customAvatars.length > 1 ? (
        <View className={p.section}>
          <KidText className={p.label}>{t("avatar")}</KidText>
          <View className={p.row}>
            {MODELS.map((m) => (
              <PlaygroundChip
                key={m.id}
                accessibilityRole="togglebutton"
                isSelected={look.model === m.id}
                onPress={() => setModel(m.id)}
              >
                {t(`avatars.${m.labelKey}`)}
              </PlaygroundChip>
            ))}
            {customAvatars.map((asset) => {
              const ref = customAssetRef(asset.id);
              return (
                <PlaygroundChip
                  key={asset.id}
                  accessibilityRole="togglebutton"
                  isSelected={look.model === ref}
                  onPress={() => setModel(ref)}
                >
                  {asset.name}
                </PlaygroundChip>
              );
            })}
          </View>
        </View>
      ) : null}

      <View className={cn(p.row, "justify-between")}>
        <PlaygroundChip onPress={() => change(defaultLook(look.model))}>{t("reset")}</PlaygroundChip>
        <KidText className={p.status} accessibilityLiveRegion="polite">
          {status === "saved" ? t("saved") : status === "failed" ? t("saveFailed") : ""}
        </KidText>
      </View>
    </>
  );
}
