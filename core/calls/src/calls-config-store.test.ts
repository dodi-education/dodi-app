import { describe, expect, it } from "vitest";

import { createCallsConfigStore } from "./calls-config-store";

function setup(isEnabled = true) {
  const counts = { loads: 0 };
  let release: (() => void) | null = null;
  const store = createCallsConfigStore({
    getConfig: async () => {
      counts.loads += 1;
      if (hold.isHeld) await new Promise<void>((resolve) => (release = resolve));
      return { is_enabled: isEnabled };
    },
  });
  const hold = { isHeld: false, release: () => release?.() };
  return { store, counts, hold };
}

describe("the calls config", () => {
  it("starts off and loads once", async () => {
    const { store, counts } = setup();
    expect(store.getState()).toMatchObject({ isEnabled: false, loaded: false });
    expect(await store.getState().load()).toBe(true);
    expect(await store.getState().load()).toBe(true);
    expect(counts.loads).toBe(1);
    expect(store.getState()).toMatchObject({ isEnabled: true, loaded: true });
  });

  it("shares one request between callers", async () => {
    const { store, counts, hold } = setup();
    hold.isHeld = true;
    const a = store.getState().load();
    const b = store.getState().load();
    await Promise.resolve();
    hold.release();
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(counts.loads).toBe(1);
  });

  it("loads again when forced or after a clear", async () => {
    const { store, counts } = setup(false);
    await store.getState().load();
    await store.getState().load(true);
    expect(counts.loads).toBe(2);
    store.getState().clear();
    expect(store.getState().loaded).toBe(false);
    await store.getState().load();
    expect(counts.loads).toBe(3);
  });

  it("drops an answer that arrives after a clear", async () => {
    const { store, hold } = setup();
    hold.isHeld = true;
    const loading = store.getState().load();
    await Promise.resolve();
    store.getState().clear();
    hold.release();
    await loading;
    expect(store.getState()).toMatchObject({ isEnabled: false, loaded: false });
  });
});
