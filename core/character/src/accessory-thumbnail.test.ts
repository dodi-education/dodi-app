import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as THREE from "three";
import { describe, expect, it } from "vitest";

import { ACCESSORY_THUMBNAIL_PX, buildAccessoryThumbnail } from "./accessory-thumbnail";
import { ACCESSORIES, ACCESSORY_LIST } from "./character-catalog";
import { parseCharacterFile } from "./character-files";
import { isOutlineHull } from "./hull-outline";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

async function fileOf(name: string) {
  const bytes = readFileSync(`${REPO}characters/accessories/${name}/${name}.glb`);
  return parseCharacterFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/** The item's own vertices (hulls aside) in the camera's clip space. */
function clipExtent(scene: THREE.Scene, camera: THREE.OrthographicCamera): { min: number; max: number } {
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  let min = Infinity;
  let max = -Infinity;
  const point = new THREE.Vector3();
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || isOutlineHull(obj)) return;
    const position = obj.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(obj.matrixWorld).project(camera);
      min = Math.min(min, point.x, point.y);
      max = Math.max(max, point.x, point.y);
    }
  });
  return { min, max };
}

describe("accessory thumbnails", () => {
  it.each(ACCESSORY_LIST)("frames %s whole, with room around it, large enough to recognise", async (name) => {
    const thumbnail = buildAccessoryThumbnail(await fileOf(name), ACCESSORIES[name].socket);
    const { min, max } = clipExtent(thumbnail.scene, thumbnail.camera);
    expect(min).toBeGreaterThan(-0.95);
    expect(max).toBeLessThan(0.95);
    // The longer side fills well over a third of the picture.
    expect(max - min).toBeGreaterThan(0.7);
    thumbnail.dispose();
  });

  it("draws with the character's toon materials and an outline hull", async () => {
    const { scene } = buildAccessoryThumbnail(await fileOf("party_hat"), "socket_head_top");
    let shaded = 0;
    let hulls = 0;
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (isOutlineHull(obj)) hulls++;
      else if (obj.material instanceof THREE.ShaderMaterial || obj.material instanceof THREE.MeshBasicMaterial) shaded++;
    });
    expect(shaded).toBeGreaterThan(0);
    expect(hulls).toBeGreaterThan(0);
  });

  it("shows what rides on the back from behind, everything else from the front", async () => {
    const front = buildAccessoryThumbnail(await fileOf("scarf"), "socket_neck");
    const back = buildAccessoryThumbnail(await fileOf("scarf"), "socket_back");
    const centerZ = (t: typeof front) => new THREE.Box3().setFromObject(t.scene).getCenter(new THREE.Vector3()).z;
    expect(front.camera.position.z).toBeGreaterThan(centerZ(front));
    expect(back.camera.position.z).toBeLessThan(centerZ(back));
  });

  it("survives a file with nothing to draw", () => {
    const thumbnail = buildAccessoryThumbnail({ scene: new THREE.Group(), animations: [] });
    expect(thumbnail.camera.right).toBeGreaterThan(0);
    expect(ACCESSORY_THUMBNAIL_PX).toBeGreaterThanOrEqual(128);
  });
});
