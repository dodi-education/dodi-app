import { afterEach, describe, expect, it, vi } from "vitest";

import { applyModelCatalog, MODEL_CATALOG_VERSION } from "@dodi/ai/model-catalog";
import { BUILT_IN_AI_PROVIDERS, getAIProviders, getModelDefinition } from "@dodi/ai/providers";

import {
  createModelCatalogStore,
  MODEL_CATALOG_CACHE_KEY,
  MODEL_CATALOG_PATH,
} from "./model-catalog-store";
import type { KeyValueStorage, PlatformApi } from "./platform";

function catalogWith(modelId: string) {
  return {
    version: MODEL_CATALOG_VERSION,
    providers: { venice: { models: [{ id: modelId, name: modelId, capabilities: ["image"] }] } },
  };
}

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function fakeApi(respond: () => Promise<Response>) {
  const request = vi.fn(async (path: string) => {
    expect(path).toBe(MODEL_CATALOG_PATH);
    return respond();
  });
  return { api: { request } as unknown as PlatformApi, request };
}

afterEach(() => {
  applyModelCatalog(null);
});

describe("model catalog store", () => {
  it("applies the cached catalog synchronously at startup", () => {
    const preferences = memoryStorage({ [MODEL_CATALOG_CACHE_KEY]: JSON.stringify(catalogWith("cached-model")) });
    const { api, request } = fakeApi(async () => new Response("null"));
    const store = createModelCatalogStore({ api, preferences });

    expect(store.getState().isApplied).toBe(true);
    expect(getModelDefinition("venice", "cached-model")).toBeDefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("ignores an unreadable cache", () => {
    const preferences = memoryStorage({ [MODEL_CATALOG_CACHE_KEY]: "{not json" });
    const store = createModelCatalogStore({ api: fakeApi(async () => new Response("null")).api, preferences });
    expect(store.getState().isApplied).toBe(false);
    expect(getAIProviders()).toBe(BUILT_IN_AI_PROVIDERS);
  });

  it("fetches once, applies and caches, then stays fresh until the refresh interval", async () => {
    let clock = 1_000;
    const preferences = memoryStorage();
    const { api, request } = fakeApi(async () => new Response(JSON.stringify(catalogWith("fresh-model"))));
    const store = createModelCatalogStore({ api, preferences, now: () => clock });

    await Promise.all([store.getState().load(), store.getState().load()]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(getModelDefinition("venice", "fresh-model")).toBeDefined();
    expect(store.getState().revision).toBe(1);
    expect(JSON.parse(preferences.data[MODEL_CATALOG_CACHE_KEY])).toEqual(catalogWith("fresh-model"));

    await store.getState().load();
    expect(request).toHaveBeenCalledTimes(1);

    clock += 60 * 60 * 1000;
    await store.getState().load();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("drops back to the built-in list when the server has no catalog", async () => {
    const preferences = memoryStorage({ [MODEL_CATALOG_CACHE_KEY]: JSON.stringify(catalogWith("old-model")) });
    const { api } = fakeApi(async () => new Response("null"));
    const store = createModelCatalogStore({ api, preferences });

    await store.getState().load();
    expect(store.getState().isApplied).toBe(false);
    expect(getAIProviders()).toBe(BUILT_IN_AI_PROVIDERS);
    expect(preferences.data[MODEL_CATALOG_CACHE_KEY]).toBe("null");
  });

  it("keeps the cached catalog when offline and retries after a minute", async () => {
    let clock = 0;
    const preferences = memoryStorage({ [MODEL_CATALOG_CACHE_KEY]: JSON.stringify(catalogWith("cached-model")) });
    const { api, request } = fakeApi(async () => Promise.reject(new TypeError("Network request failed")));
    const store = createModelCatalogStore({ api, preferences, now: () => clock });

    await store.getState().load();
    expect(getModelDefinition("venice", "cached-model")).toBeDefined();

    await store.getState().load();
    expect(request).toHaveBeenCalledTimes(1);
    clock += 60 * 1000;
    await store.getState().load();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not hold a caller longer than the wait, and applies a late response", async () => {
    let release: (res: Response) => void = () => {};
    const { api } = fakeApi(() => new Promise<Response>((resolve) => (release = resolve)));
    const store = createModelCatalogStore({ api, preferences: memoryStorage(), waitMs: 5 });

    await store.getState().load();
    expect(store.getState().isApplied).toBe(false);

    release(new Response(JSON.stringify(catalogWith("late-model"))));
    await vi.waitFor(() => expect(getModelDefinition("venice", "late-model")).toBeDefined());
  });
});
