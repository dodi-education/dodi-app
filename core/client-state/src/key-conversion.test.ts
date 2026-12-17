import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { fieldKeyId, generateVaultMasterKey } from "@dodi/crypto";
import { VaultSession, type DataKeyKind, type StoredDataKey } from "@dodi/vault";

import { createConnectivityStore } from "./connectivity-store";
import { openWithKeys } from "./data-key-ring";
import { createKeyConversion, sha256Hex, watchKeyConversion } from "./key-conversion";
import { json, spyKids } from "./parent-pages.test-support";
import type { VaultState, VaultStore } from "./vault-store";

/**
 * The client's half of the conversion, with the real vault against a small
 * stand-in for the platform (the platform's half runs on real Postgres in
 * platform/src/services/data-keys.test.ts).
 */

const MIA = "11111111-1111-4111-8111-111111111111";
const PIRATE = "33333333-3333-4333-8333-333333333333";

interface Value {
  kind: DataKeyKind;
  subject: string;
  column: string;
  id: string;
  value: string;
}

function setup(options: { isEnabled?: boolean; pageSize?: number } = {}) {
  const vmk = generateVaultMasterKey();
  const pageSize = options.pageSize ?? 2;
  const platform = {
    keys: [] as StoredDataKey[],
    grants: [] as Array<{ key_id: string; kid_id: string; key_enc: string }>,
    values: [] as Value[],
    clients: [] as object[],
    /** Runs before each request; throw to break the connection there. */
    before: (_path: string, _method: string): void => {},
  };
  const current = (kind: string, id: string) =>
    platform.keys.find((k) => k.kind === kind && k.subject_id === id && k.is_current);

  const request = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    platform.before(path, method);
    const url = new URL(path, "https://platform.test");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    switch (`${method} ${url.pathname}`) {
      case "GET /api/kids":
        return json([{ id: MIA }]);
      case `GET /api/kids/${MIA}`:
        return json({ id: MIA, companions: [{ persona_id: PIRATE }, { persona_id: null }] });
      case "GET /api/personas":
        return json([
          { id: PIRATE, account_id: "a", is_system_default: false },
          { id: "default", account_id: null, is_system_default: true },
        ]);
      case "GET /api/vault/data-keys":
        return json({ keys: platform.keys, is_enabled: options.isEnabled ?? true });
      case "POST /api/vault/data-keys": {
        const row = body as unknown as StoredDataKey & { replaces?: string };
        const existing = current(row.kind, row.subject_id);
        if ((existing?.id ?? undefined) !== row.replaces) return json({ code: "KEY_EXISTS" }, 409);
        if (existing) existing.is_current = false;
        const { replaces: _replaces, ...key } = row;
        platform.keys.push({ ...key, is_current: true });
        return json({ ok: true }, 201);
      }
      case "GET /api/vault/data-key-grants": {
        const kidKey = current("kid", MIA);
        const personaKey = current("persona", PIRATE);
        const isGranted = platform.grants.some(
          (g) => g.key_id === personaKey?.id && fieldKeyId(g.key_enc) === kidKey?.id,
        );
        return json({ missing: isGranted ? [] : [{ persona_id: PIRATE, kid_id: MIA }] });
      }
      case "POST /api/vault/data-key-grants":
        platform.grants.push(body as never);
        return json({ ok: true }, 201);
      case "GET /api/authorized-clients":
        return json({ clients: platform.clients, account_id: "acc" });
      case "GET /api/vault/reseal": {
        const kind = url.searchParams.get("kind")!;
        const id = url.searchParams.get("subject_id")!;
        const key = current(kind, id)!;
        const start = Number(url.searchParams.get("cursor") ?? "0");
        const left = platform.values
          .map((v, index) => ({ v, index }))
          .filter(({ v, index }) => index >= start && v.kind === kind && v.subject === id && fieldKeyId(v.value) !== key.id);
        const page = left.slice(0, pageSize);
        return json({
          key_id: key.id,
          values: page.map(({ v }) => ({ column: v.column, id: v.id, value: v.value })),
          next: left.length > pageSize ? String(page[page.length - 1].index + 1) : null,
        });
      }
      case "POST /api/vault/reseal": {
        let stored = 0;
        for (const item of body.values as Array<{ column: string; id: string; previous_sha256: string; value: string }>) {
          const row = platform.values.find((v) => v.column === item.column && v.id === item.id);
          if (row && sha256Hex(row.value) === item.previous_sha256) {
            row.value = item.value;
            stored += 1;
          }
        }
        return json({ stored });
      }
    }
    if (method === "DELETE" && url.pathname.startsWith("/api/vault/data-keys/")) {
      const id = url.pathname.split("/").pop();
      if (platform.values.some((v) => fieldKeyId(v.value) === id)) return json({ code: "KEY_IN_USE" }, 409);
      platform.keys = platform.keys.filter((k) => k.id !== id);
      return json({ ok: true });
    }
    throw new Error(`unexpected ${method} ${path}`);
  });

  /** One of the family's devices. */
  const device = (areDataKeysEnabled = options.isEnabled ?? true) => {
    const session = new VaultSession(vmk.slice());
    session.loadDataKeys(platform.keys);
    const vault = createStore(() => ({
      session,
      status: "unlocked",
      areDataKeysEnabled,
      refreshDataKeys: async () => {
        session.loadDataKeys(platform.keys);
      },
    })) as unknown as VaultStore;
    const { kids, invalidate } = spyKids();
    const connectivity = createConnectivityStore(true);
    const conversion = createKeyConversion({ api: { request }, vault, kids, connectivity });
    return { session, vault, conversion, connectivity, invalidate };
  };

  const seed = (session: VaultSession) => {
    const add = (kind: DataKeyKind, subject: string, column: string, value: string) =>
      platform.values.push({ kind, subject, column, id: String(platform.values.length), value });
    for (const [i, text] of ["Mia", "dossier", "day one", "day two", "loves mangos"].entries()) {
      add("kid", MIA, `c${i}`, session.encryptField(text));
    }
    add("kid", MIA, "birthdate", "2019-05-06"); // from before encryption
    add("persona", PIRATE, "soul", session.encryptField("Arr"));
  };
  const TEXTS = ["Mia", "dossier", "day one", "day two", "loves mangos", "2019-05-06", "Arr"];
  const read = (session: VaultSession) => platform.values.map((v) => session.decryptField(v.value));
  return { platform, request, device, seed, read, TEXTS };
}

describe("converting a family", () => {
  it("creates the keys, moves everything over, grants the persona and changes no content", async () => {
    const { platform, device, seed, read, TEXTS } = setup();
    const tablet = device();
    seed(tablet.session);
    expect(await tablet.conversion.run()).toEqual({ status: "done", skipped: 0 });

    const mia = tablet.session.currentKeyId("kid", MIA)!;
    const pirate = tablet.session.currentKeyId("persona", PIRATE)!;
    expect(platform.keys.map((k) => k.id).sort()).toEqual([mia, pirate].sort());
    expect(platform.values.map((v) => fieldKeyId(v.value))).toEqual([mia, mia, mia, mia, mia, mia, pirate]);
    expect(read(tablet.session)).toEqual(TEXTS);
    expect(platform.grants).toMatchObject([{ key_id: pirate, kid_id: MIA }]);
    expect(tablet.invalidate).toHaveBeenCalled();

    // Any other device of the family reads it; a second run has nothing to do.
    expect(read(device().session)).toEqual(TEXTS);
    const before = JSON.stringify(platform);
    expect(await device().conversion.run()).toEqual({ status: "done", skipped: 0 });
    expect(JSON.stringify(platform)).toBe(before);
  });

  it("survives an interruption at every single request, with everything readable", async () => {
    const reference = setup();
    const first = reference.device();
    reference.seed(first.session);
    await first.conversion.run();
    const total = reference.request.mock.calls.length;
    expect(total).toBeGreaterThan(10);

    for (let stopAt = 1; stopAt <= total; stopAt++) {
      const { platform, device, seed, read, TEXTS } = setup();
      const tablet = device();
      seed(tablet.session);
      let n = 0;
      platform.before = () => {
        if (++n === stopAt) throw new TypeError("connection lost");
      };
      expect(await tablet.conversion.run(), `stopped at request ${stopAt}`).toEqual({ status: "interrupted" });
      platform.before = () => {};
      const phone = device();
      expect(read(phone.session)).toEqual(TEXTS);
      expect(await phone.conversion.run()).toEqual({ status: "done", skipped: 0 });
      expect(read(phone.session)).toEqual(TEXTS);
      expect(platform.values.some((v) => fieldKeyId(v.value) === "k1")).toBe(false);
    }
  });

  it("works when two devices do it at once", async () => {
    const { platform, device, seed, read, TEXTS } = setup();
    const a = device();
    const b = device();
    seed(a.session);
    await Promise.all([a.conversion.run(), b.conversion.run()]);
    const c = device();
    expect(await c.conversion.run()).toEqual({ status: "done", skipped: 0 });
    expect(platform.keys).toHaveLength(2);
    for (const { session } of [a, b, c]) expect(read(session)).toEqual(TEXTS);
  });

  it("leaves a value alone that does not open, and says so", async () => {
    const { platform, device, seed } = setup();
    const tablet = device();
    seed(tablet.session);
    const foreign = new VaultSession(generateVaultMasterKey()).encryptField("?");
    platform.values[1].value = foreign;
    expect(await tablet.conversion.run()).toEqual({ status: "done", skipped: 1 });
    expect(platform.values[1].value).toBe(foreign);
  });

  it("does nothing while switched off, offline or not allowed", async () => {
    const off = setup({ isEnabled: false });
    expect(await off.device().conversion.run()).toEqual({ status: "not_now" });
    expect(off.request).not.toHaveBeenCalled();

    const { device, request } = setup();
    const offline = device();
    offline.connectivity.getState().reportOffline();
    expect(await offline.conversion.run()).toEqual({ status: "not_now" });
    request.mockImplementation(async () => json({}, 403));
    expect(await device().conversion.run()).toEqual({ status: "not_now" });
  });

  it("starts by itself after unlocking, and when it is switched on later", () => {
    const run = vi.fn(async () => ({ status: "done", skipped: 0 }) as const);
    const vault = createStore(() => ({
      session: null as unknown,
      areDataKeysEnabled: false,
    })) as unknown as VaultStore;
    watchKeyConversion(vault, { run, replaceKidKey: vi.fn() });
    vault.setState({ session: {} as VaultSession } as Partial<VaultState>);
    expect(run).not.toHaveBeenCalled();
    vault.setState({ areDataKeysEnabled: true });
    expect(run).toHaveBeenCalledTimes(1);
    vault.setState({ error: "x" });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("replacing a lost device's key", () => {
  it("moves the kid and its personas to new keys; the old ones open nothing any more", async () => {
    const { platform, device, seed, read, TEXTS } = setup();
    const tablet = device();
    seed(tablet.session);
    await tablet.conversion.run();
    const old = platform.keys.map((k) => k.id);

    expect(await tablet.conversion.replaceKidKey(MIA)).toEqual({ status: "done", skipped: 0 });
    expect(platform.keys.some((k) => old.includes(k.id))).toBe(false);
    expect(platform.values.some((v) => old.includes(fieldKeyId(v.value)!))).toBe(false);
    expect(read(tablet.session)).toEqual(TEXTS);
    expect(read(device().session)).toEqual(TEXTS);
    const grant = platform.grants[platform.grants.length - 1];
    expect(fieldKeyId(grant.key_enc)).toBe(tablet.session.currentKeyId("kid", MIA));
  });

  it("goes on with the next run when interrupted", async () => {
    const { platform, device, seed, read, TEXTS } = setup();
    const tablet = device();
    seed(tablet.session);
    await tablet.conversion.run();
    platform.before = (path, method) => {
      if (method === "POST" && path === "/api/vault/reseal") throw new TypeError("connection lost");
    };
    expect(await tablet.conversion.replaceKidKey(MIA)).toEqual({ status: "interrupted" });
    expect(platform.keys).toHaveLength(4);
    platform.before = () => {};
    const phone = device();
    expect(read(phone.session)).toEqual(TEXTS);
    expect(await phone.conversion.run()).toEqual({ status: "done", skipped: 0 });
    expect(platform.keys).toHaveLength(2);
  });
});

describe("openWithKeys", () => {
  it("loads the keys again for something sealed under a key made elsewhere", async () => {
    const { platform, device, seed } = setup();
    const tablet = device();
    const phone = device();
    seed(tablet.session);
    await tablet.conversion.run();
    const sealed = platform.values[0].value;
    expect(() => phone.session.decryptField(sealed)).toThrow();
    expect(await openWithKeys(phone.vault, (s) => s.decryptField(sealed))).toBe("Mia");
  });
});
