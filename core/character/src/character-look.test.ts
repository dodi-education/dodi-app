import { describe, expect, it } from "vitest";

import { COLOR_SWATCHES, accessoriesBySocket, type AccessoryRef } from "./character-catalog";
import {
  defaultLook,
  isSameLook,
  sanitizeLook,
  shadeFor,
  withAccessoryToggled,
  withAccessoryWorn,
} from "./character-look";

describe("sanitizeLook", () => {
  it("reads garbage as the default look", () => {
    expect(sanitizeLook(null)).toEqual(defaultLook());
    expect(sanitizeLook("x")).toEqual(defaultLook());
  });

  it("falls back to the default model and drops what the model doesn't offer", () => {
    const look = sanitizeLook({
      model: "dragon",
      colors: { skin: "#FF0000", dark: "#000000", beak: "red", suit: "#00ff00" },
      accessories: ["party_hat", "headphones", "crown", "party_hat"],
    });
    expect(look).toEqual({ v: 1, model: "dodi", colors: { skin: "#ff0000", suit: "#00ff00" }, accessories: ["party_hat"] });
  });
});

describe("isSameLook", () => {
  it("ignores order", () => {
    const a = sanitizeLook({ colors: { skin: "#111111", suit: "#222222" }, accessories: ["glasses", "scarf"] });
    const b = sanitizeLook({ colors: { suit: "#222222", skin: "#111111" }, accessories: ["scarf", "glasses"] });
    expect(isSameLook(a, b)).toBe(true);
    expect(isSameLook(a, defaultLook())).toBe(false);
  });
});

describe("shadeFor", () => {
  it("uses a swatch's own shadow tone", () => {
    expect(shadeFor(COLOR_SWATCHES[3].base)).toBe(COLOR_SWATCHES[3].shade);
  });

  it("darkens other colors like the model's own pair", () => {
    expect(shadeFor("#808080", "#ffffff", "#c0c0c0")).toBe("#606060");
    expect(shadeFor("#808080")).toBe("#606060");
  });
});

describe("wearing accessories, one per socket", () => {
  const HAT_ID = "0b9f2f1e-4c1d-4b6e-9a2e-1f2d3c4b5a69";
  const santa = `custom:${HAT_ID}` as const;
  const sockets = new Map([[HAT_ID, "socket_head_top"]]);

  it("replaces whatever sits on the same socket", () => {
    const look = { ...defaultLook(), accessories: ["party_hat", "scarf"] as AccessoryRef[] };
    expect(withAccessoryWorn(look, santa, sockets).accessories).toEqual(["scarf", santa]);
  });

  it("toggles off a worn accessory", () => {
    const look = { ...defaultLook(), accessories: [santa] as AccessoryRef[] };
    expect(withAccessoryToggled(look, santa, sockets).accessories).toEqual([]);
  });
});

describe("accessoriesBySocket", () => {
  it("groups in socket order with unknown sockets last", () => {
    const items = [
      { id: "scarf", socket: "socket_neck" },
      { id: "x", socket: null },
      { id: "hat", socket: "socket_head_top" },
      { id: "crown", socket: "socket_head_top" },
    ];
    expect(accessoriesBySocket(items, (i) => i.socket).map((g) => [g.socket, g.items.map((i) => i.id)])).toEqual([
      ["socket_head_top", ["hat", "crown"]],
      ["socket_neck", ["scarf"]],
      [null, ["x"]],
    ]);
  });
});
