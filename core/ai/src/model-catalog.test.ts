import { afterEach, describe, expect, it } from "vitest";

import {
  applyModelCatalog,
  MODEL_CATALOG_VERSION,
  mergeModelCatalog,
  parseModelCatalog,
} from "./model-catalog";
import {
  BUILT_IN_AI_PROVIDERS,
  defaultModelFor,
  getAIProviders,
  getModelDefinition,
  getModelOutputCap,
  getProviderDefinition,
} from "./providers";

const v = MODEL_CATALOG_VERSION;

afterEach(() => {
  applyModelCatalog(null);
});

describe("parseModelCatalog", () => {
  it("rejects anything that is not a catalog of this version", () => {
    expect(parseModelCatalog(null)).toBeNull();
    expect(parseModelCatalog([])).toBeNull();
    expect(parseModelCatalog({ providers: {} })).toBeNull();
    expect(parseModelCatalog({ version: v + 1, providers: {} })).toBeNull();
    expect(parseModelCatalog({ version: v, providers: [] })).toBeNull();
  });

  it("drops unknown providers and invalid entries, keeping the rest", () => {
    const catalog = parseModelCatalog({
      version: v,
      providers: {
        "made-up": { models: [{ id: "x", name: "X", capabilities: ["image"] }] },
        gemini: {
          models: [
            { id: "gemini-9", name: "Gemini 9", capabilities: ["text", "thinking", "teleport"], maxOutputTokens: 1000 },
            { id: "no-caps", name: "No caps", capabilities: ["teleport"] },
            { id: "", name: "Empty id", capabilities: ["image"] },
            { name: "No id", capabilities: ["image"] },
            { id: "gemini-9", name: "Duplicate", capabilities: ["image"] },
            { id: "bad-cap", name: "Bad cap", capabilities: ["image"], maxOutputTokens: -5, aspectRatios: ["1:1", "wide"] },
          ],
          hidden: ["gemini-3.5-flash", 7],
          defaultModels: { thinking: "gemini-9", teleport: "x", image: 3 },
          voices: [{ id: "Leda", name: "Leda" }, { id: 1 }],
        },
      },
    });

    expect(catalog?.providers).not.toHaveProperty("made-up");
    const gemini = catalog?.providers.gemini;
    expect(gemini?.models).toEqual([
      { id: "gemini-9", name: "Gemini 9", capabilities: ["text", "thinking"], maxOutputTokens: 1000 },
      { id: "bad-cap", name: "Bad cap", capabilities: ["image"], aspectRatios: ["1:1"] },
    ]);
    expect(gemini?.hidden).toEqual(["gemini-3.5-flash"]);
    expect(gemini?.defaultModels).toEqual({ thinking: "gemini-9" });
    expect(gemini?.voices).toEqual([{ id: "Leda", name: "Leda" }]);
  });

  it("skips models that require a feature this build lacks", () => {
    const doc = {
      version: v,
      providers: {
        gemini: {
          models: [
            { id: "needs-new-api", name: "New", capabilities: ["image"], requires: ["interactions-api"] },
            { id: "plain", name: "Plain", capabilities: ["image"] },
          ],
        },
      },
    };
    expect(parseModelCatalog(doc)?.providers.gemini?.models?.map((m) => m.id)).toEqual(["plain"]);
    expect(
      parseModelCatalog(doc, new Set(["interactions-api"]))?.providers.gemini?.models?.map((m) => m.id),
    ).toEqual(["needs-new-api", "plain"]);
  });

  it("ignores an empty voice list instead of wiping the voices", () => {
    const catalog = parseModelCatalog({ version: v, providers: { gemini: { voices: [] } } });
    expect(catalog?.providers.gemini).toEqual({});
  });
});

describe("mergeModelCatalog", () => {
  it("lists catalog models first, replaces built-in ids and drops hidden ones", () => {
    const builtInGemini = BUILT_IN_AI_PROVIDERS.find((p) => p.id === "gemini")!;
    const [first, second] = builtInGemini.models;
    const merged = mergeModelCatalog(BUILT_IN_AI_PROVIDERS, {
      version: v,
      providers: {
        gemini: {
          models: [
            { id: "gemini-new", name: "New", capabilities: ["image"], requires: [] },
            { id: second.id, name: "Renamed", capabilities: second.capabilities },
          ],
          hidden: [first.id],
        },
      },
    });
    const gemini = merged.find((p) => p.id === "gemini")!;
    expect(gemini.models[0]).toEqual({ id: "gemini-new", name: "New", capabilities: ["image"] });
    expect(gemini.models[1].name).toBe("Renamed");
    expect(gemini.models.map((m) => m.id)).not.toContain(first.id);
    expect(gemini.models.filter((m) => m.id === second.id)).toHaveLength(1);
    expect(gemini.models).toHaveLength(builtInGemini.models.length);
    // Untouched providers keep their built-in definition.
    expect(merged.find((p) => p.id === "anthropic")).toBe(
      BUILT_IN_AI_PROVIDERS.find((p) => p.id === "anthropic"),
    );
  });
});

describe("applyModelCatalog", () => {
  it("switches every registry lookup to the merged catalog and back", () => {
    expect(
      applyModelCatalog({
        version: v,
        providers: {
          venice: {
            models: [
              {
                id: "flux-9",
                name: "Flux 9",
                capabilities: ["image"],
                aspectRatios: ["1:1", "4:5"],
              },
              { id: "big-text", name: "Big", capabilities: ["text", "thinking"], maxOutputTokens: 200_000 },
            ],
            defaultModels: { image: "flux-9" },
          },
        },
      }),
    ).toBe(true);

    expect(getProviderDefinition("venice")?.models[0].id).toBe("flux-9");
    expect(getModelDefinition("venice", "flux-9")?.aspectRatios).toEqual(["1:1", "4:5"]);
    expect(getModelOutputCap("venice", "big-text")).toBe(200_000);
    expect(defaultModelFor("venice", "image")).toBe("flux-9");

    expect(applyModelCatalog(null)).toBe(false);
    expect(getAIProviders()).toBe(BUILT_IN_AI_PROVIDERS);
    expect(getModelDefinition("venice", "flux-9")).toBeUndefined();
  });

  it("falls back to the built-in registry on an unreadable document", () => {
    applyModelCatalog({ version: v, providers: { venice: { defaultModels: { image: "z-image-turbo" } } } });
    expect(applyModelCatalog("garbage")).toBe(false);
    expect(getAIProviders()).toBe(BUILT_IN_AI_PROVIDERS);
  });
});

describe("defaultModelFor", () => {
  it("prefers defaultModels when it names a listed model with the capability", () => {
    applyModelCatalog({
      version: v,
      providers: { venice: { defaultModels: { image: "nano-banana-3", thinking: "nano-banana-3" } } },
    });
    expect(defaultModelFor("venice", "image")).toBe("nano-banana-3");
    // nano-banana-3 cannot think: the first thinking model wins instead.
    expect(defaultModelFor("venice", "thinking")).toBe(
      BUILT_IN_AI_PROVIDERS.find((p) => p.id === "venice")!.models.find((m) =>
        m.capabilities.includes("thinking"),
      )!.id,
    );
  });

  it("is empty for a capability the provider has no model for", () => {
    expect(defaultModelFor("anthropic", "image")).toBe("");
  });
});
