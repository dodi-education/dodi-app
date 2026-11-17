import { describe, expect, it, vi } from "vitest";

import { generateVaultMasterKey } from "@dodi/crypto";
import type { Milestones } from "@dodi/games/milestones";
import { VaultSession } from "@dodi/vault";

import {
  MilestoneRewardError,
  milestonesByReward,
  setMilestoneReward,
  withMilestoneReward,
} from "./studio-milestones";

const DECLARED: Milestones = {
  v: 1,
  items: [
    { key: "door-01", label: "Door 1", availableOn: "2026-12-01", reward: "hat" },
    { key: "door-02", label: "Door 2", availableOn: "2026-12-02" },
    { key: "door-03", reward: "hat" },
  ],
};

describe("withMilestoneReward", () => {
  it("switches one milestone's reward and keeps the rest", () => {
    const next = withMilestoneReward(DECLARED, "door-02", "scarf");
    expect(next.items[1]).toEqual({ key: "door-02", label: "Door 2", availableOn: "2026-12-02", reward: "scarf" });
    expect(next.items[0]).toBe(DECLARED.items[0]);
  });

  it("clears a reward without leaving the field behind", () => {
    const next = withMilestoneReward(DECLARED, "door-01", null);
    expect(next.items[0]).toEqual({ key: "door-01", label: "Door 1", availableOn: "2026-12-01" });
    expect("reward" in next.items[0]!).toBe(false);
  });

  it("is the same object when nothing changes", () => {
    expect(withMilestoneReward(DECLARED, "door-01", "hat")).toBe(DECLARED);
    expect(withMilestoneReward(DECLARED, "door-02", null)).toBe(DECLARED);
    expect(withMilestoneReward(DECLARED, "door-99", "hat")).toBe(DECLARED);
  });

  it("groups milestones by the reward they give", () => {
    expect(milestonesByReward(DECLARED)).toEqual(new Map([["hat", ["door-01", "door-03"]]]));
  });
});

describe("setMilestoneReward", () => {
  function setup() {
    const session = new VaultSession(generateVaultMasterKey());
    const bodies: Array<Record<string, unknown>> = [];
    const put = vi.fn();
    const ports = {
      api: {
        request: async (_path: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          bodies.push(body);
          return new Response(JSON.stringify({ id: "game-1", is_system: false, publication_requested_at: null, ...body }));
        },
      },
      session: async () => session,
      games: { put, patchLocal: vi.fn(), invalidate: vi.fn() },
    };
    return { session, bodies, put, ports };
  }

  it("seals only the milestones and caches the opened row", async () => {
    const { bodies, put, ports } = setup();
    const { milestones, row } = await setMilestoneReward(
      ports,
      "game-1",
      DECLARED,
      { key: "door-02", reward: "scarf" },
      [{ id: "scarf" }],
    );
    expect(Object.keys(bodies[0]!)).toEqual(["milestones"]);
    expect(String(bodies[0]!.milestones)).toMatch(/^enc:v1:/);
    expect(JSON.stringify(bodies[0])).not.toContain("door-02");
    expect(milestones.items[1]?.reward).toBe("scarf");
    expect(row?.milestones).toEqual(milestones);
    expect(put).toHaveBeenCalledWith(row);
  });

  it("leaves other milestones alone, even one whose accessory is gone", async () => {
    const { ports } = setup();
    // "hat" was deleted: it is not among the family's rewards any more.
    const { milestones } = await setMilestoneReward(ports, "game-1", DECLARED, { key: "door-02", reward: "scarf" }, [
      { id: "scarf" },
    ]);
    expect(milestones.items[0]?.reward).toBe("hat");
  });

  it("refuses a reward that is not one of the family's reward accessories, before any request", async () => {
    const { bodies, ports } = setup();
    await expect(
      setMilestoneReward(ports, "game-1", DECLARED, { key: "door-02", reward: "scarf" }, [{ id: "hat" }]),
    ).rejects.toMatchObject({ reason: "unknown_reward" });
    expect(bodies).toEqual([]);
  });

  it("clears a reward, and sends nothing when nothing changes", async () => {
    const { bodies, ports } = setup();
    const cleared = await setMilestoneReward(ports, "game-1", DECLARED, { key: "door-01", reward: null }, []);
    expect("reward" in cleared.milestones.items[0]!).toBe(false);
    const same = await setMilestoneReward(ports, "game-1", DECLARED, { key: "door-02", reward: null }, []);
    expect(same).toEqual({ milestones: DECLARED, row: null });
    expect(bodies).toHaveLength(1);
  });

  it("refuses a malformed declaration", async () => {
    const { ports } = setup();
    const broken = { v: 1, items: [{ key: "a", reward: "hat" }, { key: "a" }] } as Milestones;
    await expect(
      setMilestoneReward(ports, "game-1", broken, { key: "a", reward: null }, []),
    ).rejects.toBeInstanceOf(MilestoneRewardError);
  });
});
