"use client";

import { useEffect, useMemo, useState } from "react";

import { assetsForKid, hasCustomAssetRefs, lookWithKnownAssets } from "@dodi/client-state/character-asset-store";
import type { CompanionLook } from "@dodi/character/character-look";
import type { UnlockedAssets } from "@dodi/types/milestones";

import { useCharacterAssetStore } from "@/stores/character-asset-store";

/**
 * The look as the 3D character can wear it: the family's own avatars and
 * accessories only while they exist (a deleted one falls back to the catalog).
 * Null while the asset list it needs is loading. Rewards count only once this
 * kid unlocked them (`unlocked`, the kid's set): a sibling's never shows, and
 * one won on Discover is worn from its published file. Mobile: lib/use-worn-look.
 */
export function useWornLook(look: CompanionLook, unlocked?: UnlockedAssets): CompanionLook | null {
  const assets = useCharacterAssetStore((s) => s.assets);
  const load = useCharacterAssetStore((s) => s.load);
  const [hasListFailed, setHasListFailed] = useState(false);
  const needsList = hasCustomAssetRefs(look) && assets === null;

  useEffect(() => {
    if (!needsList) return;
    let isCurrent = true;
    load().catch(() => {
      if (isCurrent) setHasListFailed(true); // offline or locked: show the catalog look
    });
    return () => {
      isCurrent = false;
    };
  }, [needsList, load]);

  return useMemo(
    () => lookWithKnownAssets(look, assetsForKid(hasListFailed && !assets ? [] : assets, unlocked)),
    [look, assets, hasListFailed, unlocked],
  );
}
