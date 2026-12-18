import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import {
  fieldKeyId,
  fromBase64Url,
  generateDeviceKeyPairs,
  generateVaultMasterKey,
  toBase64Url,
  unwrapKeyWithDevice,
} from "@dodi/crypto";
import { signDeviceKeys } from "@dodi/protocol/agent-key";
import {
  derivePairingKeys,
  formatExplorerQr,
  formatGlobeCode,
  parseDeviceQr,
  parseGlobeCode,
  proveDevice,
  verifyDelivery,
  type PairedDeviceKind,
  type PairingSecret,
} from "@dodi/protocol/device-pairing";
import { VaultSession } from "@dodi/vault";

import { createDevicePairing, refreshExplorerKeys, type DeviceSetupHandle } from "./device-pairing";
import { createDeviceSetupFlow, removeDevice } from "./device-setup-flow";
import type { KeyConversion } from "./key-conversion";
import { json } from "./parent-pages.test-support";
import type { VaultStore } from "./vault-store";

/**
 * The app's half of pairing with real keys, against a small stand-in for the
 * platform and a device that only knows what its code says.
 */
const MIA = "11111111-1111-4111-8111-111111111111";
const WIFI = { ssid: "Zuhause", password: "super-geheim-123" };

type Delivery = { key_id: string; wrap: Parameters<typeof unwrapKeyWithDevice>[1]; proof: string };

function newDevice() {
  const deviceId = `device-${Math.random().toString(16).slice(2, 12)}0000`;
  const keys = generateDeviceKeyPairs();
  const kemPublicKey = toBase64Url(keys.kem.publicKey);
  const identity = {
    deviceId,
    kemPublicKey,
    signPublicKey: toBase64Url(keys.sign.publicKey),
    kemKeySignature: signDeviceKeys(keys.sign.secretKey, deviceId, kemPublicKey),
  };
  return { keys, identity };
}

function setup() {
  const vmk = generateVaultMasterKey();
  const session = new VaultSession(vmk.slice());
  session.loadDataKeys([session.createDataKey("kid", MIA).row]);
  const platform = {
    setups: new Map<string, { status: string; device: Record<string, string> | null }>(),
    completed: null as null | { device_id: string; delivery: Delivery; trust_enc: string },
    clients: [] as object[],
    /** Answers to POST /api/device-setups before it succeeds. */
    refusals: [] as Array<[string, number]>,
    completeRefusals: [] as string[],
    isOffline: false,
  };
  const sent: string[] = [];
  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (platform.isOffline) throw new TypeError("offline");
    const method = init?.method ?? "GET";
    sent.push(`${method} ${path} ${String(init?.body ?? "")}`);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === "/api/device-setups") {
      if (method === "GET") return json({ kinds: ["explorer", "toaster"] });
      const refusal = platform.refusals.shift();
      if (refusal) return json({ code: refusal[0] }, refusal[1]);
      platform.setups.set("s1", { status: "open", device: null });
      return json({ id: "s1", expires_at: new Date(Date.now() + 600_000).toISOString(), account_id: "acc" }, 201);
    }
    if (path === "/api/authorized-clients") return json({ clients: platform.clients, account_id: "acc" });
    if (path.endsWith("/complete")) {
      const refusal = platform.completeRefusals.shift();
      if (refusal) return json({ code: refusal }, 409);
      platform.completed = body;
      platform.setups.set("s1", { status: "completed", device: null });
      return json({ client_id: "c1" }, 201);
    }
    if (path === "/api/device-setups/s1") {
      if (method === "DELETE") platform.setups.delete("s1");
      const state = platform.setups.get("s1");
      return state ? json(state) : json({}, 404);
    }
    return json({ ok: true });
  });
  const refreshDataKeys = vi.fn(async () => {});
  const vault = createStore(() => ({ session, refreshDataKeys })) as unknown as VaultStore;
  const run = vi.fn(async () => ({ status: "done", skipped: 0 }) as const);
  const replaceKidKey = vi.fn<KeyConversion["replaceKidKey"]>(async () => ({ status: "done", skipped: 0 }));
  const stored = new Map<string, string>();
  const preferences = {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
  };
  const newPairing = (now?: () => number) =>
    createDevicePairing({
      api: { request },
      vault,
      keyConversion: { run, replaceKidKey },
      preferences: preferences as never,
      wait: async () => {},
      now,
    });

  /** A device that read `code` redeems it, like the platform would pass it on. */
  async function redeem(read: PairingSecret, device = newDevice()) {
    const keys = await derivePairingKeys(read);
    platform.setups.set("s1", {
      status: "redeemed",
      device: {
        device_id: device.identity.deviceId,
        kem_public_key: device.identity.kemPublicKey,
        sign_public_key: device.identity.signPublicKey,
        kem_key_signature: device.identity.kemKeySignature,
        proof: proveDevice(keys, read, device.identity),
      },
    });
    return { device, keys };
  }
  return { platform, session, vmk, vault, sent, stored, newPairing, redeem, run, replaceKidKey, refreshDataKeys, request };
}

async function started(t: ReturnType<typeof setup>, kind: PairedDeviceKind) {
  const pairing = t.newPairing();
  const handle = (await pairing.start({ kind, kidId: MIA })) as DeviceSetupHandle;
  expect(handle).not.toHaveProperty("error");
  return { pairing, handle };
}

describe("adding a device", () => {
  it("hands an explorer Mia's key and nothing else; the device can check and use it", async () => {
    const t = setup();
    const { pairing, handle } = await started(t, "explorer");
    expect(await pairing.check(handle)).toBe("waiting");

    // All the device has is the picture of the code.
    const code = parseDeviceQr(formatExplorerQr(handle.secret, WIFI));
    if (code?.type !== "setup") throw new Error("not a setup code");
    expect(code.wifi).toEqual(WIFI);
    const { device, keys } = await t.redeem(code.setup);
    expect(await pairing.check(handle)).toBe("connected");

    const { delivery, device_id } = t.platform.completed!;
    expect(
      verifyDelivery(
        keys.family,
        { deviceId: device_id, accountId: "acc", kidId: MIA, keyId: delivery.key_id, wrap: delivery.wrap },
        delivery.proof,
      ),
    ).toBe(true);
    const key = unwrapKeyWithDevice(device.keys.kem.secretKey, delivery.wrap);
    const explorer = VaultSession.forKidDevice({ kidId: MIA, keyId: delivery.key_id, key });
    expect(explorer.decryptField(t.session.forKid(MIA).encryptField("loves mangos"))).toBe("loves mangos");
    expect(() => explorer.decryptField(t.session.encryptField("provider key"))).toThrow();
  });

  it("hands a globe the family key", async () => {
    const t = setup();
    const { pairing, handle } = await started(t, "globe");
    const { device } = await t.redeem(parseGlobeCode(formatGlobeCode(handle.secret).toLowerCase())!);
    expect(await pairing.check(handle)).toBe("connected");
    const { delivery } = t.platform.completed!;
    expect(delivery.key_id).toBe("k1");
    expect(unwrapKeyWithDevice(device.keys.kem.secretKey, delivery.wrap)).toEqual(t.vmk);
  });

  it("never sends or saves the code's secret or the Wi-Fi password", async () => {
    const t = setup();
    const { pairing, handle } = await started(t, "explorer");
    formatExplorerQr(handle.secret, WIFI);
    const saved = [...t.stored.values()].join();
    expect(fieldKeyId(saved)).toBe("k1"); // sealed
    expect(Object.keys(t.session.decryptJson<object>(saved)!).sort()).toEqual(
      ["accountId", "expiresAt", "id", "kidId", "secret"].sort(),
    );
    await t.redeem(handle.secret);
    await pairing.check(handle);
    const everything = t.sent.join("\n");
    for (const secret of [handle.secret.secret, WIFI.password, toBase64Url(new TextEncoder().encode(WIFI.password))]) {
      expect(everything).not.toContain(secret);
      expect(saved).not.toContain(secret);
    }
    expect([...t.stored.values()].join()).toBe(""); // gone once connected
  });

  it("refuses a device that did not read this code, and kills the code", async () => {
    for (const kind of ["explorer", "globe"] as const) {
      const t = setup();
      const { pairing, handle } = await started(t, kind);
      const guess = (await started(setup(), kind)).handle.secret;
      await t.redeem({ ...guess, lookupId: handle.secret.lookupId });
      expect(await pairing.check(handle)).toBe("wrong_code");
      expect(t.platform.completed).toBeNull();
      expect(await pairing.check(handle)).toBe("expired");
    }
  });

  it("refuses a platform that swaps in its own key", async () => {
    const t = setup();
    const { pairing, handle } = await started(t, "explorer");
    await t.redeem(handle.secret);
    const state = t.platform.setups.get("s1")!;
    state.device!.kem_public_key = newDevice().identity.kemPublicKey;
    expect(await pairing.check(handle)).toBe("wrong_code");
    expect(t.platform.completed).toBeNull();
  });

  it("finishes moving the kid's data first, and draws another code when one is taken", async () => {
    const t = setup();
    t.platform.refusals.push(["KID_NOT_READY", 409], ["LOOKUP_TAKEN", 409]);
    await started(t, "explorer");
    expect(t.run).toHaveBeenCalledTimes(1);
    const lookups = t.sent.filter((s) => s.startsWith("POST /api/device-setups ")).map((s) => /"lookup_id":"([^"]+)"/.exec(s)![1]);
    expect(new Set(lookups).size).toBe(3);

    t.platform.refusals.push(["KID_NOT_READY", 409], ["KID_NOT_READY", 409]);
    expect(await t.newPairing().start({ kind: "explorer", kidId: MIA })).toEqual({ error: "kid_not_ready" });
    t.platform.refusals.push(["X", 429]);
    expect(await t.newPairing().start({ kind: "globe", kidId: MIA })).toEqual({ error: "rate_limited" });
  });

  it("goes on when the kid's key changed meanwhile, or the connection drops", async () => {
    const t = setup();
    const { pairing, handle } = await started(t, "explorer");
    await t.redeem(handle.secret);
    t.platform.isOffline = true;
    expect(await pairing.check(handle)).toBe("waiting");
    t.platform.isOffline = false;
    t.platform.completeRefusals.push("KEY_OUTDATED");
    expect(await pairing.check(handle)).toBe("waiting");
    expect(t.refreshDataKeys).toHaveBeenCalled();
    expect(await pairing.check(handle)).toBe("connected");
  });

  it("completes after the app was closed, within the ten minutes", async () => {
    const t = setup();
    const { handle } = await started(t, "globe");
    await t.redeem(handle.secret);
    expect(await t.newPairing().resume()).toBe("connected"); // a fresh start of the app
    expect(await t.newPairing().resume()).toBeNull();

    const late = setup();
    await started(late, "globe");
    expect(await late.newPairing(() => Date.now() + 600_001).resume()).toBeNull();
    expect([...late.stored.values()].join()).toBe("");
  });

  it("offers the kinds it knows", async () => {
    expect(await setup().newPairing().loadKinds()).toEqual(["explorer"]);
  });
});

describe("a kid's new key", () => {
  async function connected() {
    const t = setup();
    const { pairing, handle } = await started(t, "explorer");
    const { device, keys } = await t.redeem(handle.secret);
    await pairing.check(handle);
    const { trust_enc, delivery } = t.platform.completed!;
    const client = {
      id: "c1",
      kind: "explorer",
      status: "active",
      device_id: device.identity.deviceId,
      trust_enc,
      kid_key_id: delivery.key_id,
      kid_ids: [MIA],
    };
    return { t, device, keys, client };
  }

  it("reaches the kid's other explorers, provably from the family", async () => {
    const { t, device, keys, client } = await connected();
    t.platform.clients = [client];
    await refreshExplorerKeys({ request: t.request }, t.session);
    expect(t.sent.some((s) => s.startsWith("PUT"))).toBe(false); // it has the current one

    const { row } = t.session.createDataKey("kid", MIA);
    t.session.loadDataKeys([row]);
    await refreshExplorerKeys({ request: t.request }, t.session);
    const put = t.sent.find((s) => s.startsWith("PUT /api/authorized-clients/c1/kid-key "))!;
    const delivery = JSON.parse(put.slice(put.indexOf("{"))) as Delivery;
    expect(delivery.key_id).toBe(row.id);
    const about = { deviceId: device.identity.deviceId, accountId: "acc", kidId: MIA, keyId: row.id, wrap: delivery.wrap };
    expect(verifyDelivery(keys.family, about, delivery.proof)).toBe(true);
    const key = unwrapKeyWithDevice(device.keys.kem.secretKey, delivery.wrap);
    const sealed = t.session.forKid(MIA).encryptField("new");
    expect(VaultSession.forKidDevice({ kidId: MIA, keyId: row.id, key }).decryptField(sealed)).toBe("new");
  });

  it("goes to the key verified when pairing, not to one the platform lists", async () => {
    const { t, client } = await connected();
    t.session.loadDataKeys([t.session.createDataKey("kid", MIA).row]);
    // A record the family did not seal, or one about another device, gets nothing.
    const stranger = new VaultSession(generateVaultMasterKey());
    t.platform.clients = [
      { ...client, trust_enc: stranger.encryptJson({ v: 1 }) },
      { ...client, device_id: "device-of-someone-else" },
      { ...client, trust_enc: null },
    ];
    await refreshExplorerKeys({ request: t.request }, t.session);
    expect(t.sent.some((s) => s.startsWith("PUT"))).toBe(false);
  });

  it("is never the family key by accident", () => {
    const session = new VaultSession(generateVaultMasterKey());
    const { kemPublicKey } = newDevice().identity;
    expect(() => session.wrapKidKeyForDevice(MIA, kemPublicKey)).toThrow("no key of its own");
    expect(fromBase64Url(kemPublicKey).length).toBeGreaterThan(1000);
  });
});

describe("the Add device dialog", () => {
  const handle = { id: "s1", secret: { kind: "globe", lookupId: "ABCD", secret: "EFGHJKMN" } } as DeviceSetupHandle;
  const flowWith = (answers: string[], start: unknown = handle) => {
    const cancel = vi.fn(async () => {});
    const check = vi.fn(async () => answers.shift() ?? "waiting");
    const flow = createDeviceSetupFlow({ start: async () => start, check, cancel } as never, () => Promise.resolve());
    return { flow, cancel, check };
  };
  const input = { kind: "globe" as const, kidId: MIA };

  it("shows the code until the device is connected", async () => {
    const { flow } = flowWith(["waiting", "waiting", "connected"]);
    const steps: string[] = [];
    flow.subscribe((s) => steps.push(s.step));
    await flow.getState().start(input);
    await vi.waitFor(() => expect(flow.getState().step).toBe("connected"));
    expect(steps).toEqual(["form", "code", "connected"]);
  });

  it("goes back to the form with the reason", async () => {
    const { flow } = flowWith(["wrong_code"]);
    await flow.getState().start(input);
    await vi.waitFor(() => expect(flow.getState()).toMatchObject({ step: "form", error: "wrong_code", setup: null }));
    const failed = flowWith([], { error: "rate_limited" });
    await failed.flow.getState().start(input);
    expect(failed.flow.getState().error).toBe("rate_limited");
  });

  it("kills an unused code when closed, and stops asking", async () => {
    const { flow, cancel, check } = flowWith([]);
    await flow.getState().start(input);
    flow.getState().close();
    expect(cancel).toHaveBeenCalledWith(handle);
    const asked = check.mock.calls.length;
    await new Promise((r) => setTimeout(r, 5));
    expect(check.mock.calls.length).toBeLessThanOrEqual(asked + 1);
    expect(flow.getState()).toMatchObject({ step: "form", setup: null });
  });
});

describe("removing a device", () => {
  const explorer = { id: "c1", kind: "explorer" as const, kid_ids: [MIA] };

  it("replaces the kid's key only when the device was lost, and only after removing it", async () => {
    const t = setup();
    const deps = { api: { request: t.request } as never, keyConversion: { run: t.run, replaceKidKey: t.replaceKidKey } };
    expect(await removeDevice(deps, explorer, false)).toBe("removed");
    expect(t.replaceKidKey).not.toHaveBeenCalled();

    t.replaceKidKey.mockImplementationOnce(async () => {
      expect(t.sent.at(-1)).toContain("DELETE /api/authorized-clients/c1");
      return { status: "done", skipped: 0 };
    });
    expect(await removeDevice(deps, explorer, true)).toBe("replaced");
    t.replaceKidKey.mockResolvedValueOnce({ status: "interrupted" });
    expect(await removeDevice(deps, explorer, true)).toBe("replace_failed");
    expect(await removeDevice(deps, { ...explorer, kind: "globe" }, true)).toBe("removed");
    t.platform.isOffline = true;
    expect(await removeDevice(deps, explorer, true)).toBe("failed");
  });
});
