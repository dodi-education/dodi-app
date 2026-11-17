import * as THREE from "three";

import type { CharacterFile } from "./character-files";
import { HullOutline } from "./hull-outline";
import { characterMaterial } from "./toon-materials";

/**
 * A picture of one accessory for the Look panel's tiles, drawn from its own
 * .glb: the same toon shading and outline as on the character, framed on the
 * item alone. Nothing is stored or uploaded for it, so every accessory a kid
 * can pick (catalog, the family's own, unlocked rewards) gets one the same
 * way. Clients render it once per session (web: a detached canvas, app: a
 * headless expo-gl context) and show the image.
 */

/** Square edge of the rendered picture, in pixels (tiles show it at about a third). */
export const ACCESSORY_THUMBNAIL_PX = 192;

// The character's outline colour when the file names none (character-stage's fallback).
const LINE_COLOR = "#34506a";
// The accessory line weight on the character (character-stage's ACCESSORY_HULL_THICKNESS).
const HULL_THICKNESS = 0.0095 * 1.12 * 0.7 * 0.6 * 1.5;
const CAMERA_DISTANCE = 5;
// Share of the picture left free around the item.
const PADDING = 0.14;
// A character faces +Z: seen from its front, a little from the right and from above.
const FRONT_VIEW = new THREE.Vector3(0.45, 0.35, 1).normalize();
// What rides on the back (wings, a backpack) is seen from behind.
const BACK_VIEW = new THREE.Vector3(0.45, 0.35, -1).normalize();

export interface AccessoryThumbnail {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  /** Free the geometries, materials and textures (the file is used up). */
  dispose(): void;
}

/**
 * The scene and camera for an accessory's picture. Takes ownership of
 * `file.scene` (parse the file again for the stage). `socket` picks the side
 * it is seen from.
 */
export function buildAccessoryThumbnail(file: CharacterFile, socket: string | null = null): AccessoryThumbnail {
  const root = file.scene;
  const hull = new HullOutline(new THREE.Color(LINE_COLOR), HULL_THICKNESS, HULL_THICKNESS);
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj);
  });
  for (const mesh of meshes) {
    mesh.material = characterMaterial(mesh.material as THREE.Material);
    mesh.frustumCulled = false;
  }
  root.updateMatrixWorld(true);
  // Measured before the hulls hang under the meshes (they share the geometry).
  const box = new THREE.Box3().setFromObject(root);
  for (const mesh of meshes) hull.add(mesh, true);

  const scene = new THREE.Scene();
  scene.add(root);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, CAMERA_DISTANCE * 2);
  frameBox(camera, box, socket === "socket_back" ? BACK_VIEW : FRONT_VIEW);

  return {
    scene,
    camera,
    dispose: () => {
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.geometry.dispose();
        for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          const map = (material as THREE.MeshBasicMaterial).map;
          map?.dispose();
          material.dispose();
        }
      });
    },
  };
}

/** Point an orthographic camera at `box` from `toCamera` so the whole box fits the square, with padding. */
function frameBox(camera: THREE.OrthographicCamera, box: THREE.Box3, toCamera: THREE.Vector3): void {
  const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  camera.position.copy(center).addScaledVector(toCamera, CAMERA_DISTANCE);
  camera.up.set(0, 1, 0);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);

  // The box's corners along the camera's right and up axes give the extent it must show.
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  let half = 0;
  if (!box.isEmpty()) {
    const corner = new THREE.Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          corner.set(x, y, z).sub(center);
          half = Math.max(half, Math.abs(corner.dot(right)), Math.abs(corner.dot(up)));
        }
      }
    }
  }
  // An empty or degenerate file still gets a sane frustum.
  half = Math.max(half, 0.01) / (1 - PADDING * 2) + HULL_THICKNESS;
  camera.left = -half;
  camera.right = half;
  camera.top = half;
  camera.bottom = -half;
  camera.updateProjectionMatrix();
}

/** An offscreen picture: what the app's snapshot reads (a headless context has no canvas). */
export interface OffscreenThumbnail {
  framebuffer: WebGLFramebuffer;
  size: number;
  dispose(): void;
}

/**
 * Draw a thumbnail into a render target instead of the renderer's own buffer
 * and hand back its framebuffer, for contexts without a canvas (expo-gl's
 * headless context, read with GLView.takeSnapshotAsync). `background` fills
 * behind the item; null leaves it transparent.
 */
export function renderThumbnailOffscreen(
  renderer: THREE.WebGLRenderer,
  thumbnail: Pick<AccessoryThumbnail, "scene" | "camera">,
  size: number = ACCESSORY_THUMBNAIL_PX,
  background: THREE.ColorRepresentation | null = null,
): OffscreenThumbnail {
  const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.setClearColor(background ?? 0x000000, background === null ? 0 : 1);
  renderer.clear();
  renderer.render(thumbnail.scene, thumbnail.camera);
  renderer.setRenderTarget(previous);
  const properties = renderer.properties.get(target) as { __webglFramebuffer?: WebGLFramebuffer };
  if (!properties.__webglFramebuffer) {
    target.dispose();
    throw new Error("thumbnail render target has no framebuffer");
  }
  return { framebuffer: properties.__webglFramebuffer, size, dispose: () => target.dispose() };
}
