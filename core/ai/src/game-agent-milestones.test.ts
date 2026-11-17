import { describe, expect, it, vi } from "vitest";

import type { RewardAssetOption } from "@dodi/games/milestones";

import { buildAgentTools, executeTool, type ToolContext } from "./game-agent-tools";

const REWARDS: RewardAssetOption[] = [
  { id: "asset-santa", name: "Santa hat", description: "Red and white", socket: "socket_head_top" },
  { id: "asset-scarf", name: "Scarf", description: "Striped", socket: "socket_neck" },
];

const WRITE_BASE = {
  code: "<html>milestone_reached set_milestone_result</html>",
  markdown: "# Calendar",
  title: "Advent",
  capabilities: ["milestones"],
};

const withRewards = (overrides: Partial<ToolContext> = {}): ToolContext => ({
  listRewardAssets: vi.fn(async () => REWARDS),
  ...overrides,
});

describe("buildAgentTools list_reward_assets", () => {
  it("is offered only when the host can list rewards", () => {
    const names = (opts: Parameters<typeof buildAgentTools>[0]) =>
      buildAgentTools(opts).map((t) => t.name);
    expect(names({ backgroundImage: false })).not.toContain("list_reward_assets");
    expect(names({ backgroundImage: false, rewardAssets: true })).toContain("list_reward_assets");
  });

  it("puts milestones on both code-writing tools", () => {
    const tools = buildAgentTools({ backgroundImage: false });
    for (const name of ["write_game_code", "edit_game_code"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(Object.keys(tool.input_schema.properties ?? {})).toContain("milestones");
    }
  });
});

describe("executeTool list_reward_assets", () => {
  it("lists id, name, description and socket only, fetching once per run", async () => {
    const listRewardAssets = vi.fn(async () =>
      REWARDS.map((r) => ({ ...r, glb: "big", extra: true }) as RewardAssetOption),
    );
    const context: ToolContext = { listRewardAssets };
    const first = JSON.parse((await executeTool("list_reward_assets", {}, context)).result);
    expect(first).toEqual({ ok: true, assets: REWARDS });
    await executeTool("list_reward_assets", {}, context);
    expect(listRewardAssets).toHaveBeenCalledTimes(1);
  });

  it("says rewards are unavailable without the port", async () => {
    const { result } = await executeTool("list_reward_assets", {}, {});
    expect(JSON.parse(result)).toMatchObject({ ok: false });
  });

  it("tells the model what to do when the family has none", async () => {
    const { result } = await executeTool(
      "list_reward_assets",
      {},
      { listRewardAssets: async () => [] },
    );
    expect(JSON.parse(result)).toMatchObject({ ok: true, assets: [] });
    expect(JSON.parse(result).message).toContain("without rewards");
  });

  it("reports a failing port as a tool error", async () => {
    const { result } = await executeTool(
      "list_reward_assets",
      {},
      { listRewardAssets: async () => Promise.reject(new Error("offline")) },
    );
    expect(JSON.parse(result)).toMatchObject({ ok: false });
  });
});

describe("executeTool write_game_code milestones", () => {
  it("stores checked milestones with listed rewards", async () => {
    const { writeResult } = await executeTool(
      "write_game_code",
      {
        ...WRITE_BASE,
        milestones: {
          items: [
            { key: "door-01", label: "Door 1", availableOn: "2026-12-01", reward: "asset-santa" },
            { key: "door-02", availableOn: "2026-12-02" },
          ],
        },
      },
      withRewards(),
    );
    expect(writeResult?.milestones).toEqual({
      v: 1,
      items: [
        { key: "door-01", label: "Door 1", availableOn: "2026-12-01", reward: "asset-santa" },
        { key: "door-02", availableOn: "2026-12-02" },
      ],
    });
  });

  it("accepts a bare array", async () => {
    const { writeResult } = await executeTool(
      "write_game_code",
      { ...WRITE_BASE, milestones: [{ key: "level-1" }] },
      {},
    );
    expect(writeResult?.milestones?.items).toEqual([{ key: "level-1" }]);
  });

  it("defaults to no milestones", async () => {
    const { writeResult } = await executeTool("write_game_code", WRITE_BASE, {});
    expect(writeResult?.milestones).toBeNull();
  });

  it.each([
    ["an unknown reward id", [{ key: "door-01", reward: "asset-made-up" }], "unknown reward"],
    ["duplicate keys", [{ key: "a" }, { key: "a" }], "duplicate"],
    ["a bad date", [{ key: "a", availableOn: "2026-02-30" }], "availableOn"],
    ["a bad key", [{ key: "Door 1" }], "key"],
  ])("refuses %s and applies nothing", async (_label, items, needle) => {
    const { result, writeResult } = await executeTool(
      "write_game_code",
      { ...WRITE_BASE, milestones: { items } },
      withRewards(),
    );
    expect(writeResult).toBeUndefined();
    const parsed = JSON.parse(result);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toContain(needle);
  });

  it("refuses rewards when the host has no reward port", async () => {
    const { result, writeResult } = await executeTool(
      "write_game_code",
      { ...WRITE_BASE, milestones: { items: [{ key: "door-01", reward: "asset-santa" }] } },
      {},
    );
    expect(writeResult).toBeUndefined();
    expect(JSON.parse(result).error).toContain("Rewards are not available");
  });
});

describe("executeTool edit_game_code milestones", () => {
  const META = {
    title: "Advent",
    description: "",
    tags: [],
    progressKind: "open" as const,
    successCriteria: { description: "", match: "all" as const, conditions: [], requiredMetrics: [] },
    changeSummary: "",
    capabilities: ["milestones"],
    milestones: { v: 1 as const, items: [{ key: "door-01", reward: "asset-santa" }] },
  };
  const context = (): ToolContext =>
    withRewards({ existingCode: "<html>const a = 1;</html>", currentMeta: META });
  const editInput = { edits: [{ old_text: "a = 1", new_text: "a = 2" }], changeSummary: "- x" };

  it("keeps the milestones when omitted", async () => {
    const { writeResult } = await executeTool("edit_game_code", editInput, context());
    expect(writeResult?.milestones).toEqual(META.milestones);
  });

  it("replaces them when given, and removes them with an empty list", async () => {
    const replaced = await executeTool(
      "edit_game_code",
      { ...editInput, milestones: { items: [{ key: "door-02", reward: "asset-scarf" }] } },
      context(),
    );
    expect(replaced.writeResult?.milestones?.items).toEqual([{ key: "door-02", reward: "asset-scarf" }]);
    const removed = await executeTool(
      "edit_game_code",
      { ...editInput, milestones: { items: [] } },
      context(),
    );
    expect(removed.writeResult?.milestones).toBeNull();
  });

  it("is all-or-nothing on a bad milestone", async () => {
    const ctx = context();
    const { writeResult } = await executeTool(
      "edit_game_code",
      { ...editInput, milestones: { items: [{ key: "x", reward: "nope" }] } },
      ctx,
    );
    expect(writeResult).toBeUndefined();
    expect(ctx.existingCode).toBe("<html>const a = 1;</html>");
  });
});

describe("milestones in validate_game, view_game and read_existing_game", () => {
  const META = {
    title: "Advent",
    description: "",
    tags: [],
    progressKind: "open" as const,
    successCriteria: { description: "", match: "all" as const, conditions: [], requiredMetrics: [] },
    changeSummary: "",
    capabilities: [] as string[],
    milestones: { v: 1 as const, items: [{ key: "door-01", label: "Door 1", reward: "asset-santa" }] },
  };

  it("validate_game flags a milestone game without the protocol", async () => {
    const { result } = await executeTool(
      "validate_game",
      {},
      { existingCode: "<html></html>", currentMeta: META },
    );
    const errors: string[] = JSON.parse(result).errors;
    expect(errors.some((e) => e.includes("'milestones' capability"))).toBe(true);
    expect(errors.some((e) => e.includes("milestone_reached"))).toBe(true);
  });

  it("view_game renders with simulated milestone states, no rewards", async () => {
    const renderGame = vi.fn(async () => ({ frames: [], ready: true, warnings: [], errors: [] }));
    await executeTool("view_game", {}, { existingCode: "<html></html>", currentMeta: META, renderGame });
    expect(renderGame).toHaveBeenCalledWith(
      expect.objectContaining({
        milestones: [{ key: "door-01", label: "Door 1", isAvailable: true, isClaimed: false }],
      }),
    );
  });

  it("read_existing_game shows the declared milestones", async () => {
    const { result } = await executeTool(
      "read_existing_game",
      {},
      { existingCode: "<html></html>", currentMeta: META },
    );
    expect(result).toContain("Declared Milestones");
    expect(result).toContain("door-01");
  });
});
