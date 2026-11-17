import { describe, expect, it } from "vitest";

import { validateGameCode } from "./agent-validator";
import { createBridgeToken, ParentToGameMessageSchema } from "./bridge-protocol";
import {
  checkMilestones,
  isCalendarDate,
  isMilestoneDateReached,
  localDateOf,
  MAX_MILESTONES,
  parseMilestones,
  previewMilestoneStates,
  withoutRewards,
} from "./milestones";
import { ScreenshotRequestSchema } from "./screenshot-contract";
import { DECLARABLE_CAPABILITY_NAMES, STANDARD_TOOLS_BY_NAME, buildGameToolDeclarations } from "./toolbox";

const doors = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    key: `door-${String(i + 1).padStart(2, "0")}`,
    availableOn: `2026-12-${String(i + 1).padStart(2, "0")}`,
  }));

describe("milestone declarations", () => {
  it("reads the column default and junk as no milestones", () => {
    expect(parseMilestones({})).toBeNull();
    expect(parseMilestones("enc:v1:abc")).toBeNull();
    expect(parseMilestones({ v: 1, items: [] })).toBeNull();
    expect(parseMilestones({ v: 2, items: doors(1) })).toBeNull();
    expect(parseMilestones({ v: 1, items: doors(2) })?.items).toHaveLength(2);
  });

  it("checks keys, dates, duplicates and the size cap", () => {
    expect(checkMilestones({ v: 1, items: doors(24) }).ok).toBe(true);
    expect(checkMilestones({ v: 1, items: doors(MAX_MILESTONES + 1) }).ok).toBe(false);
    expect(checkMilestones({ v: 1, items: [{ key: "a" }, { key: "a" }] }).ok).toBe(false);
    expect(checkMilestones({ v: 1, items: [{ key: "A b" }] }).ok).toBe(false);
    expect(checkMilestones({ v: 1, items: [{ key: "a", availableOn: "2026-13-01" }] }).ok).toBe(false);
  });

  it("checks rewards against the known set", () => {
    const value = { v: 1, items: [{ key: "a", reward: "r1" }, { key: "b", reward: "r2" }] };
    expect(checkMilestones(value, new Set(["r1", "r2"])).ok).toBe(true);
    const bad = checkMilestones(value, new Set(["r1"]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]).toContain("r2");
  });

  it("knows real calendar dates", () => {
    expect(isCalendarDate("2026-12-24")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-1-1")).toBe(false);
  });

  it("compares dates by the local calendar day", () => {
    expect(localDateOf(new Date(2026, 11, 1, 0, 0, 1))).toBe("2026-12-01");
    expect(localDateOf(new Date(2026, 10, 30, 23, 59, 59))).toBe("2026-11-30");
    expect(isMilestoneDateReached({ availableOn: "2026-12-01" }, "2026-11-30")).toBe(false);
    expect(isMilestoneDateReached({ availableOn: "2026-12-01" }, "2026-12-01")).toBe(true);
    expect(isMilestoneDateReached({}, "2000-01-01")).toBe(true);
  });

  it("strips rewards", () => {
    expect(
      withoutRewards({ v: 1, items: [{ key: "a", label: "A", reward: "r", availableOn: "2026-12-01" }] }),
    ).toEqual({ v: 1, items: [{ key: "a", label: "A", availableOn: "2026-12-01" }] });
  });

  it("simulates states for previews", () => {
    const m = { v: 1 as const, items: doors(2) };
    expect(previewMilestoneStates(null)).toBeUndefined();
    expect(previewMilestoneStates(m)?.every((s) => s.isAvailable && !s.isClaimed)).toBe(true);
    expect(previewMilestoneStates(m, "2026-12-01")?.map((s) => s.isAvailable)).toEqual([true, false]);
  });
});

describe("milestones on the bridge", () => {
  const token = createBridgeToken();
  const gameId = "0b9f2f1e-4c1d-4b6e-9a2e-1f2d3c4b5a69";

  it("carries milestone states in dodi:init", () => {
    const parsed = ParentToGameMessageSchema.safeParse({
      type: "dodi:init",
      token,
      payload: { gameId, milestones: [{ key: "door-01", isAvailable: true, isClaimed: false }] },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects malformed milestone states", () => {
    const parsed = ParentToGameMessageSchema.safeParse({
      type: "dodi:init",
      token,
      payload: { gameId, milestones: [{ key: "door-01" }] },
    });
    expect(parsed.success).toBe(false);
  });

  it("lets a screenshot request carry them", () => {
    const parsed = ScreenshotRequestSchema.safeParse({
      version: 1,
      document: "<html></html>",
      milestones: [{ key: "door-01", isAvailable: true, isClaimed: false }],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("the milestones capability", () => {
  it("is declarable, never a voice tool, delivered by set_milestone_result", () => {
    expect(DECLARABLE_CAPABILITY_NAMES).toContain("milestones");
    expect(STANDARD_TOOLS_BY_NAME.milestones?.deliveryCommand).toBe("set_milestone_result");
    expect(buildGameToolDeclarations(["milestones"]).map((d) => d.name)).not.toContain("milestones");
  });

  const code = (body: string) =>
    `<html><body><script>window.addEventListener('message',function(e){${body}});</script></body></html>`;

  it("requires the capability and the event for declared milestones", () => {
    const missingBoth = validateGameCode(code("set_milestone_result"), { milestoneKeys: ["door-01"] });
    expect(missingBoth.errors.some((e) => e.includes("'milestones' capability"))).toBe(true);
    expect(missingBoth.errors.some((e) => e.includes("milestone_reached"))).toBe(true);

    const ok = validateGameCode(code("if(t==='set_milestone_result'){} post('milestone_reached')"), {
      capabilities: ["milestones"],
      milestoneKeys: ["door-01"],
    });
    expect(ok.errors.filter((e) => e.includes("milestone"))).toEqual([]);
  });

  it("flags the capability without declared milestones", () => {
    const r = validateGameCode(code("set_milestone_result milestone_reached"), {
      capabilities: ["milestones"],
    });
    expect(r.errors.some((e) => e.includes("no milestones"))).toBe(true);
  });
});
