import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import type { Kid } from "@dodi/types/database";
import type { UnlockedAssets } from "@dodi/types/milestones";
import { encryptCharacterAssetFields } from "@dodi/vault/character-asset-crypto";
import { openUnlockedAssets } from "@dodi/vault/kid-crypto";

import { assetsForKid, createCharacterAssetStore, type CharacterAssetEntry } from "./character-asset-store";
import { createConnectivityStore } from "./connectivity-store";
import { createGameRewards, rewardNameIn, withClaim, type LoadedMilestone } from "./game-rewards";
import type { KidStore, KidStoreState } from "./kid-store";
import { json, routedApi, unlockedVault } from "./parent-pages.test-support";

const GAME = "11111111-1111-4111-8111-111111111111";
const KID = "22222222-2222-4222-8222-222222222222";
const HAT = "6f1c1d1e-0000-4000-8000-000000000002";
const SCARF = "6f1c1d1e-0000-4000-8000-000000000003";
const DISCOVER_HAT = "6f1c1d1e-0000-4000-8000-000000000009";

const DECLARED = {
  v: 1,
  items: [
    { key: "door-01", label: "Door 1", availableOn: "2026-12-01", reward: HAT },
    { key: "door-02", label: "Door 2", availableOn: "2026-12-02", reward: SCARF },
  ],
};

/** A kid store holding one kid whose unlocked set the test controls. */
function fakeKids(initial: UnlockedAssets = { v: 1, assets: {} }) {
  let unlocked = initial;
  const store = createStore<KidStoreState>()((set, get) => ({
    list: null,
    byId: { [KID]: { id: KID, unlocked_assets: unlocked } as unknown as Kid },
    loadList: async () => [],
    loadOne: vi.fn(async () => ({ id: KID, unlocked_assets: unlocked }) as unknown as Kid),
    patchLocal: (id: string, patch: Partial<Kid>) => {
      if (patch.unlocked_assets) unlocked = patch.unlocked_assets;
      set({ byId: { ...get().byId, [id]: { ...get().byId[id], ...patch } as Kid } });
    },
    invalidate: () => {},
  })) as KidStore;
  return { store, setRemote: (next: UnlockedAssets) => (unlocked = next), current: () => unlocked };
}

function setup(opts: { today?: string; online?: boolean; initial?: UnlockedAssets } = {}) {
  const { vault, session } = unlockedVault();
  const hat = encryptCharacterAssetFields(session, {
    name: "Santa hat",
    meta: { v: 1, socket: "socket_head_top", isReward: true, nameTranslations: { de: "Nikolausmütze" } },
  });
  const scarf = encryptCharacterAssetFields(session, { name: "Scarf", meta: { v: 1, socket: "socket_neck", isReward: true } });
  const row = { byte_size: 10, created_at: "t", updated_at: "u1" };
  const patches: string[] = [];
  const api = routedApi({
    "/api/character-assets": json([
      { id: HAT, kind: "accessory", name_enc: hat.name_enc, meta_enc: hat.meta_enc, ...row },
      { id: SCARF, kind: "accessory", name_enc: scarf.name_enc, meta_enc: scarf.meta_enc, ...row },
    ]),
    "/api/character-assets/shared": json([]),
    [`/api/games/${GAME}/rewards?kidId=${KID}`]: json({
      milestones: [
        {
          key: "door-01",
          label: "Door 1",
          available_on: "2026-12-01",
          is_released: true,
          reward: {
            id: DISCOVER_HAT,
            kind: "accessory",
            name: "Santa hat",
            name_translations: { de: "Nikolausmütze" },
            socket: "socket_head_top",
            updated_at: "u2",
          },
        },
        { key: "door-02", label: "Door 2", available_on: "2026-12-02", is_released: false, reward: null },
      ],
    }),
    [`PATCH /api/kids/${KID}`]: (init?: RequestInit) => {
      patches.push(JSON.parse(String(init?.body)).unlocked_assets_enc as string);
      return json({ id: KID });
    },
  });
  const kids = fakeKids(opts.initial);
  const characterAssets = createCharacterAssetStore({ api, vault });
  const rewards = createGameRewards({
    api,
    vault,
    kids: kids.store,
    characterAssets,
    connectivity: createConnectivityStore(opts.online ?? true),
    now: () => new Date(`${opts.today ?? "2026-12-01"}T09:00:00`),
  });
  return { api, session, kids, rewards, patches, characterAssets };
}

const ownGame = { id: GAME, milestones: DECLARED, is_system: false, publication_requested_at: null };
const discoverGame = {
  id: GAME,
  milestones: { v: 1, items: DECLARED.items.map(({ reward: _r, ...m }) => m) },
  is_system: false,
  publication_requested_at: "2026-11-30T00:00:00Z",
};

describe("game rewards: loading", () => {
  it("reads an own game's rewards from the family's assets", async () => {
    const { rewards } = setup();
    const loaded = await rewards.load(ownGame, KID);
    expect(loaded?.map((m) => [m.key, m.isReleased, m.reward?.name, m.reward?.socket])).toEqual([
      ["door-01", true, "Santa hat", "socket_head_top"],
      ["door-02", true, "Scarf", "socket_neck"],
    ]);
    expect(rewardNameIn(loaded![0]!.reward!, "de-AT")).toBe("Nikolausmütze");
  });

  it("asks the server for a Discover game's released rewards", async () => {
    const { rewards } = setup();
    const loaded = await rewards.load(discoverGame, KID);
    expect(loaded?.[0]).toMatchObject({ isReleased: true, reward: { assetId: DISCOVER_HAT } });
    expect(loaded?.[1]).toMatchObject({ isReleased: false, reward: null });
  });

  it("reads a game without milestones as null", async () => {
    const { rewards } = setup();
    expect(await rewards.load({ ...ownGame, milestones: {} }, KID)).toBeNull();
  });

  it("gives the game states by the local date", async () => {
    const { rewards } = setup({ today: "2026-12-01" });
    const loaded = (await rewards.load(ownGame, KID))!;
    const claimed: UnlockedAssets = { v: 1, assets: {}, claimed: { [GAME]: ["door-01"] } };
    expect(rewards.statesFor(GAME, loaded, claimed)).toEqual([
      { key: "door-01", label: "Door 1", isAvailable: true, isClaimed: true },
      { key: "door-02", label: "Door 2", isAvailable: false, isClaimed: false },
    ]);
  });
});

describe("game rewards: claiming", () => {
  type Row = Parameters<ReturnType<typeof setup>["rewards"]["load"]>[0];
  const claim = async (s: ReturnType<typeof setup>, key: string, game: Row = ownGame) => {
    const milestones = (await s.rewards.load(game, KID))!;
    return s.rewards.claim({ kidId: KID, gameId: GAME, key, milestones });
  };

  it("grants a reward into the sealed set and patches the kid", async () => {
    const s = setup();
    const outcome = await claim(s, "door-01");
    expect(outcome).toMatchObject({ result: "granted", reward: { assetId: HAT } });
    expect(s.patches).toHaveLength(1);
    expect(s.patches[0]).not.toContain("Santa");
    const opened = openUnlockedAssets(s.session, s.patches[0]!);
    expect(Object.keys(opened.assets)).toEqual([HAT]);
    expect(opened.claimed).toEqual({ [GAME]: ["door-01"] });
    expect(s.kids.store.getState().byId[KID]?.unlocked_assets?.assets[HAT]?.name).toBe("Santa hat");
  });

  it("says already_claimed without writing, and heals a lost asset write", async () => {
    const s = setup({ initial: { v: 1, assets: {}, claimed: { [GAME]: ["door-01"] } } });
    expect((await claim(s, "door-01")).result).toBe("already_claimed");
    // The asset was missing (a lost write): it is written now.
    expect(s.patches).toHaveLength(1);
    expect((await claim(s, "door-01")).result).toBe("already_claimed");
    expect(s.patches).toHaveLength(1);
  });

  it("unions with what another device wrote meanwhile", async () => {
    const s = setup({ today: "2026-12-02" });
    const milestones = (await s.rewards.load(ownGame, KID))!;
    s.kids.setRemote({
      v: 1,
      assets: { [SCARF]: { at: "x", kind: "accessory", name: "Scarf", socket: "socket_neck", updatedAt: "u1" } },
      claimed: { [GAME]: ["door-02"] },
    });
    await s.rewards.claim({ kidId: KID, gameId: GAME, key: "door-01", milestones });
    const opened = openUnlockedAssets(s.session, s.patches[0]!);
    expect(Object.keys(opened.assets).sort()).toEqual([HAT, SCARF].sort());
    expect(opened.claimed?.[GAME]).toEqual(["door-02", "door-01"]);
  });

  it("keeps future, unreleased and unknown milestones locked", async () => {
    const s = setup({ today: "2026-12-01" });
    expect((await claim(s, "door-02")).result).toBe("not_available");
    expect((await claim(s, "door-02", discoverGame)).result).toBe("not_available");
    expect((await claim(s, "door-99")).result).toBe("not_available");
    expect(s.patches).toHaveLength(0);
  });

  it("fails offline instead of granting", async () => {
    const s = setup({ online: false });
    expect((await claim(s, "door-01")).result).toBe("failed");
    expect(s.patches).toHaveLength(0);
  });

  it("serializes claims per kid so quick doors don't overwrite each other", async () => {
    const s = setup({ today: "2026-12-02" });
    const milestones = (await s.rewards.load(ownGame, KID))!;
    await Promise.all([
      s.rewards.claim({ kidId: KID, gameId: GAME, key: "door-01", milestones }),
      s.rewards.claim({ kidId: KID, gameId: GAME, key: "door-02", milestones }),
    ]);
    const last = openUnlockedAssets(s.session, s.patches.at(-1)!);
    expect(last.claimed?.[GAME]?.sort()).toEqual(["door-01", "door-02"]);
  });
});

describe("withClaim and assetsForKid", () => {
  const reward = { assetId: HAT, name: "Santa hat", socket: "socket_head_top", updatedAt: "u" };

  it("keeps which character a reward is shaped for, into the kid's Look list", () => {
    const fitted = { ...reward, assetId: DISCOVER_HAT, fitsCharacter: "dodi" };
    const set = withClaim({ v: 1, assets: {} }, { gameId: GAME, key: "door-01", reward: fitted, at: "t" });
    expect(set.assets[DISCOVER_HAT]).toMatchObject({ socket: "socket_head_top", fitsCharacter: "dodi" });
    expect(assetsForKid([], set)?.[0]?.meta).toEqual({ v: 1, socket: "socket_head_top", fitsCharacter: "dodi", isReward: true });
    const plain = withClaim({ v: 1, assets: {} }, { gameId: GAME, key: "door-01", reward, at: "t" });
    expect(plain.assets[HAT]).not.toHaveProperty("fitsCharacter");
  });

  it("is a no-op on what is already there", () => {
    const once = withClaim({ v: 1, assets: {} }, { gameId: GAME, key: "door-01", reward, at: "t" });
    expect(withClaim(once, { gameId: GAME, key: "door-01", reward, at: "t2" })).toBe(once);
  });

  it("hides a family's reward a kid has not unlocked, and adds their Discover rewards", async () => {
    const s = setup();
    const all = await s.characterAssets.getState().load();
    const unlocked: UnlockedAssets = {
      v: 1,
      assets: {
        [HAT]: { at: "t", kind: "accessory", name: "Santa hat", socket: "socket_head_top", updatedAt: "u1" },
        [DISCOVER_HAT]: { at: "t", kind: "accessory", name: "Reindeer", socket: "socket_head_top", updatedAt: "u2" },
      },
    };
    const mine = assetsForKid(all, unlocked)!;
    expect(mine.map((a) => a.id)).toEqual([HAT, DISCOVER_HAT]);
    expect(mine.find((a) => a.id === DISCOVER_HAT)).toMatchObject({ isShared: true, meta: { isReward: true } });
    const sibling = assetsForKid(all, undefined)!;
    expect(sibling.map((a: CharacterAssetEntry) => a.id)).toEqual([]);
    expect(assetsForKid(null, unlocked)).toBeNull();
  });
});

describe("loaded milestone shape", () => {
  it("is plain data (fits the play session)", () => {
    const m: LoadedMilestone = { key: "a", isReleased: true, reward: null };
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });
});
