import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { ACCESSORY_THUMBNAIL_PX, buildAccessoryThumbnail } from "@dodi/character/accessory-thumbnail";
import {
  ACCESSORIES,
  accessorySocketOf,
  customAssetIdOf,
  isAccessoryName,
  type AccessoryRef,
} from "@dodi/character/character-catalog";
import type { CharacterFile } from "@dodi/character/character-files";
import { parseCustomAsset } from "@dodi/character/custom-assets";

import { useCharacterAssetStore } from "@/stores/character-asset-store";

/**
 * Pictures of accessories for the Look panel's tiles (@dodi/character's
 * accessory-thumbnail), drawn once per session on a detached canvas and kept
 * as data URLs in memory only: a family's own accessories are end-to-end
 * encrypted, so their pictures are never written to browser storage. This
 * module pulls in three.js; import it lazily (hooks/use-accessory-thumbnails).
 * Mobile: adapters/accessory-thumbnails.
 */

// Drawn at twice the tile's largest CSS size for sharp edges on dense screens.
const BUFFER_PX = ACCESSORY_THUMBNAIL_PX * 2;
// The canvas and its WebGL context are let go once nothing was drawn for this long.
const RELEASE_AFTER_MS = 4000;

const pictures = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
let renderer: THREE.WebGLRenderer | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

function rendererForThumbnails(): THREE.WebGLRenderer {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    renderer?.dispose();
    renderer?.forceContextLoss();
    renderer = null;
    releaseTimer = null;
  }, RELEASE_AFTER_MS);
  if (renderer) return renderer;
  // Throws without WebGL: the tile then shows the name alone.
  renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(1);
  renderer.setSize(BUFFER_PX, BUFFER_PX, false);
  return renderer;
}

async function loadFile(ref: AccessoryRef): Promise<CharacterFile> {
  if (isAccessoryName(ref)) {
    const gltf = await new GLTFLoader().loadAsync(`/characters/${ACCESSORIES[ref].file}`);
    return { scene: gltf.scene, animations: gltf.animations };
  }
  const id = customAssetIdOf(ref);
  if (id === null) throw new Error(`${ref} is not an accessory`);
  return parseCustomAsset(id, await useCharacterAssetStore.getState().getBytes(id), "accessory");
}

async function draw(ref: AccessoryRef, socket: string | null): Promise<string | null> {
  try {
    const thumbnail = buildAccessoryThumbnail(await loadFile(ref), socket);
    try {
      const gl = rendererForThumbnails();
      gl.clear();
      gl.render(thumbnail.scene, thumbnail.camera);
      return gl.domElement.toDataURL("image/png");
    } finally {
      thumbnail.dispose();
    }
  } catch (err: unknown) {
    console.warn(`[character] no picture for accessory ${ref}:`, err);
    return null;
  }
}

/**
 * The accessory's picture as a data URL, or null when it can't be drawn (no
 * WebGL, a broken file). `version` is the asset's updated_at: a replaced file
 * gets a new picture. One at a time, so opening the panel never stalls a frame
 * for long.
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
