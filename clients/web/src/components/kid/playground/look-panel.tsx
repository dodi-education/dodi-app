"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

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
import { playground as p } from "@dodi/ui-recipes";

import { Icon } from "@/components/shared/icon";
import { useAccessoryThumbnails } from "@/hooks/use-accessory-thumbnails";
import { useActiveCompanion } from "@/hooks/use-active-companion";
import { companionFlowDeps } from "@/lib/companion-flow-deps";
import { cn } from "@/lib/utils";
import { useCharacterAssetStore } from "@/stores/character-asset-store";

import { useLookEditor } from "./use-look-editor";

const KID_ACCESSORIES = ACCESSORY_LIST.filter((name) => ACCESSORIES[name].isKidSelectable);

/** One pickable accessory: a catalog one, one of the family's own, or a reward the kid unlocked. */
interface AccessoryItem {
  ref: AccessoryRef;
  label: string;
  socket: string | null;
  /** Custom accessories: the file's version (a replaced file gets a new picture). */
  version?: string;
}
const MODELS = Object.values(CHARACTER_MODELS);

/** The companion's name, saved when the field is left. Remounts per companion. */
function NameField({ kidId, companionId, saved, placeholder }: { kidId: string; companionId: string; saved: string; placeholder: string }) {
  const t = useTranslations("playground");
  const [draft, setDraft] = useState(saved);
  function save() {
    if (draft.trim() === saved) return;
    void renameCompanion(companionFlowDeps(), kidId, companionId, draft).catch(() => setDraft(saved));
  }
  return (
    <div className={cn(p.section, p.webSection)}>
      <label htmlFor="companion-name" className={p.label}>
        {t("name")}
      </label>
      <input
        id="companion-name"
        className={cn(p.input, p.webInput)}
        value={draft}
        placeholder={placeholder}
        maxLength={COMPANION_NAME_MAX_LENGTH}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </div>
  );
}

/**
 * The name, colours (one part at a time), accessories as picture tiles per
 * slot, and the avatar (when allowed). Mobile: components/kid/playground/look-panel.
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

  function setColor(material: string, base: string) {
    change({ ...look, colors: { ...look.colors, [material]: base } });
  }

  function toggleAccessory(accessory: AccessoryRef) {
    // One accessory per socket: a new hat replaces the old one.
    change(withAccessoryToggled(look, accessory, customSockets));
  }

  function setModel(id: CharacterModelRef) {
    if (id !== look.model) change({ ...defaultLook(id), accessories: look.accessories });
  }

  return (
    <>
      {kid && companion ? (
        <NameField key={`${companion.id}:${companion.name ?? ""}`} kidId={kid.id} companionId={companion.id} saved={companion.name ?? ""} placeholder={name} />
      ) : null}

      {part ? (
        <div className={cn(p.section, p.webSection)}>
          <span className={p.label}>{t("colors")}</span>
          {parts.length > 1 ? (
            <div className={cn(p.partTabs, p.webPartTabs)} role="tablist" aria-label={t("colors")}>
              {parts.map((item, index) => {
                const isActive = item === part;
                return (
                  <button
                    key={item.material}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={cn(p.partTab, p.webPartTab, isActive && p.partTabActive)}
                    onClick={() => setPartIndex(index)}
                  >
                    <span className={cn(p.partDot, p.webPartDot)} style={{ backgroundColor: colorOf(item) }} aria-hidden />
                    <span className={cn(p.partText, isActive && p.partTextActive)}>{t(`parts.${item.labelKey}`)}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div
            className={cn(p.row, p.webRow)}
            role="radiogroup"
            aria-label={t("colorFor", { part: t(`parts.${part.labelKey}`) })}
          >
            {COLOR_SWATCHES.map((swatch) => {
              const isSelected = colorOf(part) === swatch.base;
              return (
                <button
                  key={swatch.base}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-label={swatch.base}
                  className={cn(p.swatch, p.webSwatch, isSelected && p.swatchSelected)}
                  style={{ backgroundColor: swatch.base }}
                  onClick={() => setColor(part.material, swatch.base)}
                />
              );
            })}
          </div>
        </div>
      ) : null}

      <div className={cn(p.section, p.webSection)}>
        <span className={p.label}>{t("accessories")}</span>
        {accessoryGroups.map((group) => (
          <div key={group.socket ?? "other"} className={cn(p.section, p.webSection)} role="group" aria-label={t(`slots.${group.socket ?? "other"}`)}>
            <span className={p.hint}>{t(`slots.${group.socket ?? "other"}`)}</span>
            <div className={cn(p.items, p.webItems)}>
              {group.items.map((item) => {
                const isWorn = look.accessories.includes(item.ref);
                const picture = pictures[item.ref];
                return (
                  <button
                    key={item.ref}
                    type="button"
                    aria-pressed={isWorn}
                    aria-label={item.label}
                    title={item.label}
                    className={cn(p.item, p.webItem)}
                    onClick={() => toggleAccessory(item.ref)}
                  >
                    <span className={cn(p.itemBox, p.webItemBox, isWorn && p.itemBoxSelected)}>
                      {picture ? (
                        // A data URL drawn on this device: nothing for next/image to optimize.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={picture} alt="" draggable={false} className={cn(p.itemImage, p.webItemImage)} />
                      ) : picture === null ? (
                        <span className={p.itemFallback}>{item.label}</span>
                      ) : (
                        <span className={cn(p.itemLoading, p.webItemLoading)} />
                      )}
                      {isWorn ? (
                        <span className={cn(p.itemBadge, p.webItemBadge)} aria-hidden>
                          <Icon name="check" size={p.itemBadgeIcon} stroke={3} />
                        </span>
                      ) : null}
                    </span>
                    {picture === null ? null : (
                      <span className={cn(p.itemName, p.webItemName)} aria-hidden>
                        {item.label}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {kid?.can_change_companion_avatar && MODELS.length + customAvatars.length > 1 ? (
        <div className={cn(p.section, p.webSection)}>
          <span className={p.label}>{t("avatar")}</span>
          <div className={cn(p.row, p.webRow)}>
            {MODELS.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={look.model === m.id}
                className={cn(p.chip, p.webChip, look.model === m.id && p.chipSelected)}
                onClick={() => setModel(m.id)}
              >
                <span className={p.chipText}>{t(`avatars.${m.labelKey}`)}</span>
              </button>
            ))}
            {customAvatars.map((asset) => {
              const ref = customAssetRef(asset.id);
              return (
                <button
                  key={asset.id}
                  type="button"
                  aria-pressed={look.model === ref}
                  className={cn(p.chip, p.webChip, look.model === ref && p.chipSelected)}
                  onClick={() => setModel(ref)}
                >
                  <span className={p.chipText}>{asset.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className={cn(p.row, p.webRow, "justify-between")}>
        <button type="button" className={cn(p.chip, p.webChip)} onClick={() => change(defaultLook(look.model))}>
          <span className={p.chipText}>{t("reset")}</span>
        </button>
        <span className={p.status} role="status">
          {status === "saved" ? t("saved") : status === "failed" ? t("saveFailed") : ""}
        </span>
      </div>
    </>
  );
}
