import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import type { DodiAIClient } from "./dodi-ai";
import type { DodiAIBillingStore } from "./dodi-ai-billing-store";
import { acceptDodiAIOffer, createDodiAIOffer } from "./dodi-ai-offer";
import type { DodiAIDefaultsStore } from "./dodi-ai-defaults-store";
import type { DodiAIKeyStore } from "./dodi-ai-key-store";
import type { ProvidersStore } from "./providers-store";
import type { KeyValueStorage, PlatformApi } from "./platform";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

function setup(opts: {
  configured?: boolean;
  billing?: { canUse: boolean; totalCents: number } | null;
  config?: unknown;
  configStatus?: number;
}) {
  const preferences = memoryStorage();
  const billingLoad = vi.fn(async () =>
    opts.billing === undefined || opts.billing === null
      ? null
      : {
          canUse: opts.billing.canUse,
          balance: { monthlyCents: 0, extraCents: opts.billing.totalCents, totalCents: opts.billing.totalCents, currency: "EUR" },
          lastReconcileAt: null,
          lastUsagePullAt: null,
        },
  );
  const request = vi.fn(
    async () =>
      new Response(JSON.stringify(opts.config ?? null), { status: opts.configStatus ?? 200 }),
  );
  const offer = createDodiAIOffer({
    api: { request } as unknown as PlatformApi,
    dodiAI: { isConfigured: () => opts.configured ?? true } as DodiAIClient,
    dodiAIBilling: createStore(() => ({ load: billingLoad })) as unknown as DodiAIBillingStore,
    preferences,
  });
  return { offer, preferences, billingLoad, request };
}

describe("dodi AI offer", () => {
  it("offers the credit to an account with a balance and no AI set up", async () => {
    const { offer, request } = setup({ billing: { canUse: true, totalCents: 500 }, config: null });
    expect(await offer.load("acc-1")).toEqual({ totalCents: 500 });
    expect(request).toHaveBeenCalledWith("/api/ai/config");
  });

  it("treats a config with no provider picked as not set up", async () => {
    const { offer } = setup({
      billing: { canUse: true, totalCents: 500 },
      config: { thinkingProvider: null, gameProvider: null },
    });
    expect(await offer.load("acc-1")).toEqual({ totalCents: 500 });
  });

  it("offers nothing without a usable balance (no invite credit)", async () => {
    const { offer, request } = setup({ billing: { canUse: false, totalCents: 0 } });
    expect(await offer.load("acc-1")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("offers nothing in self-host mode", async () => {
    const { offer, billingLoad } = setup({ configured: false, billing: { canUse: true, totalCents: 500 } });
    expect(await offer.load("acc-1")).toBeNull();
    expect(billingLoad).not.toHaveBeenCalled();
  });

  it("leaves an account that already chose its AI alone, for good", async () => {
    const { offer, request } = setup({
      billing: { canUse: true, totalCents: 500 },
      config: { thinkingProvider: "anthropic", thinkingModel: "claude-opus-5-5" },
    });
    expect(await offer.load("acc-1")).toBeNull();
    expect(await offer.load("acc-1")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("offers nothing when the config cannot be read", async () => {
    const { offer } = setup({ billing: { canUse: true, totalCents: 500 }, configStatus: 500 });
    expect(await offer.load("acc-1")).toBeNull();
  });

  it("asks once per account and device", async () => {
    const { offer, billingLoad } = setup({ billing: { canUse: true, totalCents: 500 }, config: null });
    offer.dismiss("acc-1");
    expect(await offer.load("acc-1")).toBeNull();
    expect(billingLoad).not.toHaveBeenCalled();
    expect(await offer.load("acc-2")).toEqual({ totalCents: 500 });
  });
});

describe("accepting the offer", () => {
  function acceptDeps(opts: { keys: unknown[] | null; status?: string }) {
    const { offer, preferences, request } = setup({ billing: { canUse: true, totalCents: 500 }, config: null });
    request.mockImplementation(async () => new Response(null, { status: 200 }));
    return {
      preferences,
      request,
      deps: {
        api: { request } as unknown as PlatformApi,
        dodiAIOffer: offer,
        dodiAIKeys: createStore(() => ({
          status: opts.status ?? "active",
          load: vi.fn(async () => opts.keys),
        })) as unknown as DodiAIKeyStore,
        dodiAIDefaults: createStore(() => ({
          load: vi.fn(async () => ({ voice: { voice: "ara" } })),
        })) as unknown as DodiAIDefaultsStore,
        dodiAIBilling: createStore(() => ({ load: vi.fn(async () => null) })) as unknown as DodiAIBillingStore,
        providers: createStore(() => ({ providers: {} })) as unknown as ProvidersStore,
      },
    };
  }

  it("turns dodi AI on, saves the recommended config and stops asking", async () => {
    const { deps, preferences, request } = acceptDeps({ keys: [{}] });
    expect(await acceptDodiAIOffer(deps, "acc-1")).toEqual({ kind: "enabled" });
    const [path, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/ai/config");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toMatchObject({ voiceProvider: "dodi", gameProvider: "dodi" });
    expect(preferences.data.size).toBe(1);
  });

  it("keeps asking after a failure", async () => {
    const { deps, preferences } = acceptDeps({ keys: null, status: "error" });
    expect(await acceptDodiAIOffer(deps, "acc-1")).toEqual({ kind: "error", key: "managedEnableFailed" });
    expect(preferences.data.size).toBe(0);
  });
});
