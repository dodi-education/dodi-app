import { describe, expect, it } from "vitest";

import { STAGE, fitStage } from "./stage";

/**
 * Bug: on an iPad the app's footer menu covered the lower part of a game. The
 * app sized the stage as "the column's full width at 4:5", with no height
 * limit, so on a wide screen the stage grew taller than the space above the
 * footer (the kid's game view does not scroll). `fitStage` is the web's
 * `--stage-w`/`--stage-h` rule for a measured box: the stage is as large as
 * the box allows, never larger.
 */
const RATIO = STAGE.aspectW / STAGE.aspectH;

describe("fitStage", () => {
  it("fits the height on a wide screen (iPad in landscape)", () => {
    const box = { width: 1148, height: 560 };
    const stage = fitStage(box);
    expect(stage.height).toBeLessThanOrEqual(box.height);
    expect(stage.height).toBe(560);
    expect(stage.width).toBeCloseTo(448);
    // The bug: the full width at 4:5 would be 1435 tall.
    expect(stage.width).toBeLessThan(box.width);
  });

  it("fits the height on an iPad in portrait", () => {
    const box = { width: 788, height: 880 };
    const stage = fitStage(box);
    expect(stage.height).toBe(880);
    expect(stage.width).toBeCloseTo(704);
  });

  it("fills the width on a phone in portrait", () => {
    const stage = fitStage({ width: 328, height: 560 });
    expect(stage.width).toBe(328);
    expect(stage.height).toBeCloseTo(410);
  });

  it("is always 4:5 and never wider than the box", () => {
    for (const box of [
      { width: 320, height: 300 },
      { width: 343, height: 411 },
      { width: 788, height: 880 },
      { width: 1334, height: 1100 },
    ]) {
      const stage = fitStage(box);
      expect(stage.width / stage.height).toBeCloseTo(RATIO);
      expect(stage.width).toBeLessThanOrEqual(box.width + 1e-9);
    }
  });

  it("caps the height on roomy screens, as the web does", () => {
    expect(fitStage({ width: 1334, height: 1100 }).height).toBe(STAGE.maxHeightDesktop);
  });

  it("keeps a playable height in a very short box (the caller scrolls then)", () => {
    const stage = fitStage({ width: 800, height: 130 });
    expect(stage.height).toBe(STAGE.minHeight);
    expect(stage.width).toBeCloseTo(STAGE.minHeight * RATIO);
  });
});
