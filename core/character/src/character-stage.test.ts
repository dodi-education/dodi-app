import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { beforeAll, describe, expect, it } from "vitest";

import { ACCESSORY_NAMES, parseCharacterFile, type CharacterFile } from "./character-files";
import { CHARACTER_MODELS } from "./character-catalog";
import { characterPoseFor, IDLE_POSE } from "./character-pose";
import { CharacterStage } from "./character-stage";
import { buildMotionClip } from "./motion-clip";
import { fitMotionScript } from "./motion-script";
import { isOutlineHull } from "./hull-outline";

// The runtime files as the pipeline builds them (characters/README.md), and the
// copies the clients ship.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCES = {
  character: "characters/dodi/dodi.glb",
  headphones: "characters/accessories/headphones/headphones.glb",
  partyHat: "characters/accessories/party_hat/party_hat.glb",
};
const COPIES = {
  character: ["clients/web/public/characters/dodi.glb", "clients/mobile/assets/characters/dodi.glb"],
  headphones: [
    "clients/web/public/characters/accessories/headphones.glb",
    "clients/mobile/assets/characters/accessories/headphones.glb",
  ],
};

function bytesOf(path: string): ArrayBuffer {
  const file = readFileSync(REPO + path);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

let character: CharacterFile;
let headphones: CharacterFile;
let partyHat: CharacterFile;

beforeAll(async () => {
  character = await parseCharacterFile(bytesOf(SOURCES.character));
  headphones = await parseCharacterFile(bytesOf(SOURCES.headphones));
  partyHat = await parseCharacterFile(bytesOf(SOURCES.partyHat));
});

function newStage(): CharacterStage {
  // Fresh files each time: the stage takes ownership of the scenes.
  return new CharacterStage(
    { scene: cloneSkinned(character.scene) as THREE.Group, animations: character.animations },
    new Map([
      ["headphones", { scene: cloneSkinned(headphones.scene) as THREE.Group, animations: [] }],
      ["party_hat", { scene: cloneSkinned(partyHat.scene) as THREE.Group, animations: [] }],
    ]),
  );
}

function meshNamed(root: THREE.Object3D, name: string): THREE.Mesh | undefined {
  let found: THREE.Mesh | undefined;
  root.traverse((obj) => {
    if (!found && obj instanceof THREE.Mesh && obj.name === name && !isOutlineHull(obj)) found = obj;
  });
  return found;
}

describe("the client copies of the character files", () => {
  it("match what the pipeline built", () => {
    for (const [kind, copies] of Object.entries(COPIES)) {
      const source = Buffer.from(bytesOf(SOURCES[kind as keyof typeof SOURCES]));
      for (const copy of copies) expect(Buffer.from(bytesOf(copy)).equals(source), copy).toBe(true);
    }
  });
});

describe("parseCharacterFile", () => {
  it("reads the character with its clips and its face atlas, decoded in script", () => {
    expect(character.animations.map((clip) => clip.name)).toEqual(
      expect.arrayContaining(["idle", "listen", "think", "talk", "sleep", "deaf"]),
    );
    let atlas: THREE.Texture | null = null;
    character.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial && obj.material.map) {
        atlas = obj.material.map;
      }
    });
    expect(atlas).toBeInstanceOf(THREE.DataTexture);
    const image = (atlas as THREE.DataTexture | null)?.image;
    expect(image?.width).toBe(1024);
    expect(image?.height).toBe(512);
  });

  it("reads the accessories the app ships", () => {
    expect(ACCESSORY_NAMES).toContain("headphones");
    expect(typeof headphones.scene.userData.accessory).toBe("string");
  });
});

describe("CharacterStage", () => {
  it("builds the scene: toon materials, the accessory on its socket, hidden", () => {
    const stage = newStage();
    expect(stage.clipNames).toContain("idle");
    let toonMeshes = 0;
    stage.character.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) toonMeshes++;
    });
    expect(toonMeshes).toBeGreaterThan(0);
    const band = meshNamed(stage.character, "band") ?? stage.character.getObjectByName("band");
    expect(band).toBeDefined();
  });

  it("plays each state's clip and wears the headphones only while deaf", () => {
    const stage = newStage();
    expect(stage.setPose(IDLE_POSE, false)).toEqual({ clip: "idle", isChanged: true });
    for (const [state, clip] of [
      ["active", "listen"],
      ["sleep", "sleep"],
      ["deaf", "deaf"],
    ] as const) {
      stage.setPose(characterPoseFor({ state, isThinking: false, isSpeaking: false }), false);
      stage.update(0.2);
      expect(stage.currentClip).toBe(clip);
    }
    expect(stage.isAccessoryShown("headphones")).toBe(true);
    expect(stage.setPose(characterPoseFor({ state: "deaf", isThinking: false, isSpeaking: false }), false)).toEqual({
      clip: "deaf",
      isChanged: false,
      unchangedBecause: "same-pose",
    });
  });

  it("holds the clip's first frame under reduced motion, and plays on without it", () => {
    const stage = newStage();
    stage.setPose(characterPoseFor({ state: "sleep", isThinking: false, isSpeaking: false }), true);
    const before = JSON.stringify(stage.debugSnapshot());
    stage.update(0.5);
    expect(JSON.stringify(stage.debugSnapshot())).toBe(before);
    expect(stage.debugSnapshot().timeScale).toBe(0);
    stage.setReducedMotion(false);
    expect(stage.debugSnapshot().timeScale).toBe(1);
  });

  it("opens the jaw with the voice while talking", () => {
    let level = 1;
    const stage = new CharacterStage(
      { scene: cloneSkinned(character.scene) as THREE.Group, animations: character.animations },
      new Map(),
      { voiceLevel: () => level },
    );
    const jaw = stage.character.getObjectByName("jaw");
    expect(jaw).toBeInstanceOf(THREE.Bone);
    stage.setPose(characterPoseFor({ state: "active", isThinking: false, isSpeaking: true }), false);
    for (let i = 0; i < 30; i++) stage.update(1 / 60);
    const open = jaw?.quaternion.clone();
    level = 0;
    for (let i = 0; i < 30; i++) stage.update(1 / 60);
    expect(open && jaw ? open.angleTo(jaw.quaternion) : 0).toBeGreaterThan(0.1);
  });

  it("frames the box and finds the character in its middle, not in a corner", () => {
    const stage = newStage();
    stage.setPose(IDLE_POSE, false);
    stage.layout({
      boxWidth: 200,
      boxHeight: 200,
      canvasWidth: 300,
      canvasHeight: 300,
      bufferWidth: 600,
      bufferHeight: 600,
      pixelRatio: 2,
    });
    stage.view.apply(stage.camera, 5);
    stage.camera.updateMatrixWorld();
    expect(stage.camera.top - stage.camera.bottom).toBeCloseTo(1.8); // 1.2 units over 200 of 300 px
    expect(stage.hitTest(0, 0)).toBe(true);
    expect(stage.hitTest(0.95, 0.95)).toBe(false);
  });

  it("builds the hull outline on demand and leaves it out of hit tests", () => {
    const stage = newStage();
    expect(stage.getOutlineMode()).toBe("edges");
    stage.setOutlineMode("hull");
    let hulls = 0;
    stage.character.traverse((obj) => {
      if (isOutlineHull(obj)) {
        hulls++;
        expect(obj.visible).toBe(true);
      }
    });
    expect(hulls).toBeGreaterThan(0);
    stage.setOutlineMode("edges");
    stage.character.traverse((obj) => {
      if (isOutlineHull(obj)) expect(obj.visible).toBe(false);
    });
  });
});

describe("CharacterStage looks", () => {
  it("recolors every mesh of a material and gives it back its own colors", () => {
    const stage = newStage();
    const original = stage.materialColor("skin");
    const dark = stage.materialColor("dark");
    stage.applyLook({ colors: { skin: "#ff8a5c" }, accessories: [] });
    expect(stage.materialColor("skin")).toBe("#ff8a5c");
    expect(stage.materialColor("dark")).toBe(dark);
    let skinned = 0;
    stage.character.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || isOutlineHull(obj)) return;
      const mat = obj.material as THREE.ShaderMaterial;
      if (mat.name !== "skin") return;
      skinned++;
      expect(`#${(mat.uniforms.baseColor.value as THREE.Color).getHexString()}`).toBe("#ff8a5c");
    });
    expect(skinned).toBeGreaterThan(1);
    stage.applyLook({ colors: {}, accessories: [] });
    expect(stage.materialColor("skin")).toBe(original);
  });

  it("wears look accessories on top of the pose's own", () => {
    const stage = newStage();
    stage.setPose(characterPoseFor({ state: "active", isThinking: false, isSpeaking: false }), false);
    expect(stage.isAccessoryShown("headphones")).toBe(false);
    stage.applyLook({ colors: {}, accessories: ["headphones"] });
    expect(stage.isAccessoryShown("headphones")).toBe(true);
    stage.applyLook({ colors: {}, accessories: [] });
    expect(stage.isAccessoryShown("headphones")).toBe(false);
  });

  it("keeps a worn hat on alongside the deaf pose's headphones", () => {
    const stage = newStage();
    stage.applyLook({ colors: {}, accessories: ["party_hat"] });
    stage.setPose(characterPoseFor({ state: "deaf", isThinking: false, isSpeaking: false }), false);
    expect(stage.isAccessoryShown("headphones")).toBe(true);
    expect(stage.isAccessoryShown("party_hat")).toBe(true);
  });

  it("hides a worn accessory on the socket the pose takes, and shows it again after", () => {
    const stage = newStage();
    // Earmuffs stand-in: any accessory on the ears socket.
    const earmuffs = "custom:0b9f2f1e-4c1d-4b6e-9a2e-1f2d3c4b5a69";
    expect(stage.addAccessory(earmuffs, { scene: cloneSkinned(headphones.scene) as THREE.Group, animations: [] })).toBe(true);
    stage.applyLook({ colors: {}, accessories: [earmuffs, "party_hat"] });
    stage.setPose(characterPoseFor({ state: "active", isThinking: false, isSpeaking: false }), false);
    expect(stage.isAccessoryShown(earmuffs)).toBe(true);
    stage.setPose(characterPoseFor({ state: "deaf", isThinking: false, isSpeaking: false }), false);
    expect(stage.isAccessoryShown("headphones")).toBe(true);
    expect(stage.isAccessoryShown(earmuffs)).toBe(false);
    expect(stage.isAccessoryShown("party_hat")).toBe(true);
    stage.setPose(characterPoseFor({ state: "active", isThinking: false, isSpeaking: false }), false);
    expect(stage.isAccessoryShown(earmuffs)).toBe(true);
  });
});

describe("CharacterStage tricks", () => {
  function trickClip(stage: CharacterStage, id: string): THREE.AnimationClip {
    const trick = CHARACTER_MODELS.dodi.tricks.find((t) => t.id === id)!;
    return buildMotionClip(fitMotionScript(trick.script, CHARACTER_MODELS.dodi).script, stage.motionRig);
  }

  it("finds every rig bone by its authored name", () => {
    const stage = newStage();
    expect(stage.boneNames.sort()).toEqual([...CHARACTER_MODELS.dodi.bones].sort());
    expect(stage.motionRig.face?.name).toBe("face");
  });

  it("plays a trick once and fades back into the pose's clip", async () => {
    const stage = newStage();
    const listen = characterPoseFor({ state: "active", isThinking: false, isSpeaking: false });
    stage.setPose(listen, false);
    const clip = trickClip(stage, "wave");
    const outcome = stage.playOnce(clip, false);
    expect(stage.isPlayingTrick).toBe(true);

    // A pose change mid-trick waits for the trick.
    const thinking = characterPoseFor({ state: "active", isThinking: true, isSpeaking: false });
    expect(stage.setPose(thinking, false).isChanged).toBe(false);

    for (let t = 0; t < clip.duration + 1; t += 1 / 30) stage.update(1 / 30);
    await expect(outcome).resolves.toBe("done");
    expect(stage.isPlayingTrick).toBe(false);
    expect(stage.currentClip).toBe(thinking.clip);
  });

  it("moves the bones while it plays and puts them back after", () => {
    const stage = newStage();
    stage.setPose(IDLE_POSE, false);
    const clip = trickClip(stage, "pirouette");
    void stage.playOnce(clip, false);
    const root = stage.motionRig.bones.get("root")!;
    let maxTurn = 0;
    for (let t = 0; t < clip.duration; t += 1 / 30) {
      stage.update(1 / 30);
      maxTurn = Math.max(maxTurn, Math.abs(new THREE.Euler().setFromQuaternion(root.quaternion, "YXZ").y));
    }
    expect(maxTurn).toBeGreaterThan(Math.PI / 2);
    for (let t = 0; t < 1; t += 1 / 30) stage.update(1 / 30);
    expect(root.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(0.05);
  });

  it("cuts a trick short for the next one, and skips tricks under reduced motion", async () => {
    const stage = newStage();
    stage.setPose(IDLE_POSE, false);
    const first = stage.playOnce(trickClip(stage, "wave"), false);
    for (let i = 0; i < 10; i++) stage.update(1 / 30);
    const second = stage.playOnce(trickClip(stage, "backflip"), false);
    await expect(first).resolves.toBe("interrupted");
    // The loop stays out while the next trick plays: it alone holds the pose.
    for (let i = 0; i < 20; i++) stage.update(1 / 30);
    const running = (stage.debugSnapshot().actions as { name: string; isRunning: boolean; weight: number }[]).filter(
      (a) => a.isRunning && a.weight > 0,
    );
    expect(running).toEqual([]);
    await expect(stage.playOnce(trickClip(stage, "wave"), true)).resolves.toBe("reduced-motion");
    stage.setReducedMotion(true);
    await expect(second).resolves.toBe("interrupted");
  });
});

