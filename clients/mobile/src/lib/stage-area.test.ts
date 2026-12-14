import { describe, expect, it } from "vitest";

import { nextStageArea } from "./stage-area";

describe("nextStageArea", () => {
  it("takes the first layout as the box", () => {
    expect(nextStageArea(null, { width: 788.4, height: 880.2 }, false)).toEqual({
      box: { width: 788, height: 880 },
      viewHeight: 880,
    });
  });

  it("waits for a width", () => {
    expect(nextStageArea(null, { width: 0, height: 500 }, false)).toBeNull();
  });

  it("returns the same object when nothing changed (no re-render)", () => {
    const area = nextStageArea(null, { width: 328, height: 520 }, false);
    expect(nextStageArea(area, { width: 328.3, height: 519.8 }, false)).toBe(area);
  });

  it("keeps the stage's box while the keyboard is open, and reports what is visible", () => {
    const area = nextStageArea(null, { width: 328, height: 520 }, false);
    const typing = nextStageArea(area, { width: 328, height: 300 }, true);
    expect(typing).toEqual({ box: { width: 328, height: 520 }, viewHeight: 300 });
    // The keyboard closes: the full area is back, the box never changed.
    expect(nextStageArea(typing, { width: 328, height: 520 }, false)).toEqual(area);
  });

  it("follows a real resize (rotation, split view), keyboard or not", () => {
    const area = nextStageArea(null, { width: 788, height: 880 }, false);
    expect(nextStageArea(area, { width: 1148, height: 560 }, false)?.box).toEqual({ width: 1148, height: 560 });
    expect(nextStageArea(area, { width: 1148, height: 300 }, true)?.box).toEqual({ width: 1148, height: 300 });
    // The error banner takes a line off the area: the stage is refitted.
    expect(nextStageArea(area, { width: 788, height: 830 }, false)?.box).toEqual({ width: 788, height: 830 });
  });
});
