/**
 * Pictures of accessories for the Look panel's tiles (@dodi/character's
 * accessory-thumbnail) on the app: drawn once per session into a render
 * target on a headless expo-gl context, read back with a snapshot and kept
 * as data URIs in memory only. The snapshot file is deleted right away: a
 * family's own accessories are end-to-end encrypted, so their pictures are
 * never left on disk. Web: lib/character/accessory-thumbnails.
 */
import { File } from "expo-file-system";
import { GLView, type ExpoWebGLRenderingContext } from "expo-gl";
import {
  ACCESSORY_THUMBNAIL_PX,
  accessorySocketOf,
  buildAccessoryThumbnail,
  customAssetIdOf,
  isAccessoryName,
  parseCustomAsset,
  renderThumbnailOffscreen,
  type AccessoryRef,
  type CharacterFile,
} from "@dodi/character";
import { bytesToBase64 } from "@dodi/vault/character-asset-crypto";

import { clientState } from "@/lib/client-state";

import { createCharacterRenderer, readCatalogAccessory, type CharacterRenderer } from "./character-gl";

// The tile is white; an opaque background also keeps the picture right where a
// snapshot drops the alpha channel.
const BACKGROUND = "#ffffff";
// The headless context is let go once nothing was drawn for this long.
const RELEASE_AFTER_MS = 4000;

const pictures = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
let surface: { gl: ExpoWebGLRenderingContext; renderer: CharacterRenderer } | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

function release(): void {
  const current = surface;
  surface = null;
  releaseTimer = null;
  if (!current) return;
  current.renderer.dispose();
  void GLView.destroyContextAsync(current.gl).catch(() => {});
}

async function surfaceForThumbnails(): Promise<NonNullable<typeof surface>> {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(release, RELEASE_AFTER_MS);
  if (surface) return surface;
  const gl = await GLView.createContextAsync();
  surface = {
    gl,
    renderer: createCharacterRenderer(gl, { width: ACCESSORY_THUMBNAIL_PX, height: ACCESSORY_THUMBNAIL_PX }),
  };
  return surface;
}

async function loadFile(ref: AccessoryRef): Promise<CharacterFile> {
  if (isAccessoryName(ref)) return readCatalogAccessory(ref);
  const id = customAssetIdOf(ref);
  if (id === null) throw new Error(`${ref} is not an accessory`);
  return parseCustomAsset(id, await clientState.characterAssets.getState().getBytes(id), "accessory");
}

async function draw(ref: AccessoryRef, socket: string | null): Promise<string | null> {
  try {
    const thumbnail = buildAccessoryThumbnail(await loadFile(ref), socket);
    try {
      const { gl, renderer } = await surfaceForThumbnails();
      const offscreen = renderThumbnailOffscreen(renderer, thumbnail, ACCESSORY_THUMBNAIL_PX, BACKGROUND);
      try {
        gl.flush();
        gl.endFrameEXP();
        const snapshot = await GLView.takeSnapshotAsync(gl, {
          framebuffer: offscreen.framebuffer,
          rect: { x: 0, y: 0, width: offscreen.size, height: offscreen.size },
          format: "png",
        });
        const uri = typeof snapshot.localUri === "string" ? snapshot.localUri : snapshot.uri;
        if (typeof uri !== "string") return null;
        const file = new File(uri);
        try {
          return `data:image/png;base64,${bytesToBase64(new Uint8Array(await file.arrayBuffer()))}`;
        } finally {
          if (file.exists) file.delete();
        }
      } finally {
        offscreen.dispose();
      }
    } finally {
      thumbnail.dispose();
    }
  } catch (err: unknown) {
    console.warn(`[character] no picture for accessory ${ref}:`, err);
    return null;
  }
}

/**
 * The accessory's picture as a data URI, or null when it can't be drawn (the
 * tile then shows the name alone). `version` is the asset's updated_at: a
 * replaced file gets a new picture. One at a time.
 */
export function accessoryThumbnail(
  ref: AccessoryRef,
  options: { version?: string; customSockets?: ReadonlyMap<string, string> } = {},
): Promise<string | null> {
  const key = `${ref}@${options.version ?? ""}`;
  const known = pictures.get(key);
  if (known) return known;
  const socket = accessorySocketOf(ref, options.customSockets);
  const picture = queue.then(() => draw(ref, socket));
  queue = picture;
  pictures.set(key, picture);
  void picture.then((url) => {
    if (url === null) pictures.delete(key); // a later open may retry
  });
  return picture;
}
