import { useEffect, useState } from "react";
import type { AccessoryRef } from "@dodi/character/character-catalog";

import { accessoryThumbnail } from "@/adapters/accessory-thumbnails";

export interface ThumbnailItem {
  ref: AccessoryRef;
  /** The asset's updated_at (custom accessories): a replaced file gets a new picture. */
  version?: string;
}

/**
 * Pictures for the Look panel's accessory tiles, by ref: a data URI once
 * drawn, null when it can't be (the tile shows the name alone), absent while
 * it is on its way. Web: hooks/use-accessory-thumbnails.
 */
export function useAccessoryThumbnails(
  items: readonly ThumbnailItem[],
  customSockets: ReadonlyMap<string, string>,
): Readonly<Record<string, string | null>> {
  const [pictures, setPictures] = useState<Record<string, string | null>>({});
  // Refs and versions as one string: the effect reruns only when the set changes.
  const wanted = items.map((item) => `${item.ref}@${item.version ?? ""}`).join("|");

  useEffect(() => {
    let isCurrent = true;
    void (async () => {
      for (const item of items) {
        const uri = await accessoryThumbnail(item.ref, { version: item.version, customSockets });
        if (!isCurrent) return;
        setPictures((current) => (current[item.ref] === uri ? current : { ...current, [item.ref]: uri }));
      }
    })();
    return () => {
      isCurrent = false;
    };
    // `items` and `customSockets` are covered by `wanted` (sockets never change for an id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  return pictures;
}
