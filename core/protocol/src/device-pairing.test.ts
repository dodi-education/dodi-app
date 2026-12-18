import { describe, expect, it } from "vitest";

import { generateDeviceKeyPairs, randomBytes, toBase64Url, unwrapKeyWithDevice, wrapKeyForDevice } from "@dodi/crypto";

import { signDeviceKeys } from "./agent-key";
import {
  type DeviceIdentity,
  type PairedDeviceKind,
  createPairingSecret,
  derivePairingKeys,
  formatExplorerQr,
  formatGlobeCode,
  formatWifiQr,
  isValidWifi,
  parseDeviceQr,
  parseGlobeCode,
  proveDelivery,
  proveDevice,
  readTrustRecord,
  verifyDelivery,
  verifyDevice,
} from "./device-pairing";
import vectorFile from "../test-vectors/device-pairing.json";

const WIFI = { ssid: "Zuhause: 5 & 2,4", password: "geheim:wort äöü" };

function newDevice(deviceId = "device-0001") {
  const keys = generateDeviceKeyPairs();
  const kemPublicKey = toBase64Url(keys.kem.publicKey);
  const identity: DeviceIdentity = {
    deviceId,
    kemPublicKey,
    signPublicKey: toBase64Url(keys.sign.publicKey),
    kemKeySignature: signDeviceKeys(keys.sign.secretKey, deviceId, kemPublicKey),
  };
  return { keys, identity };
}

describe("the code", () => {
  it("survives the trip through a QR code, whatever the Wi-Fi is called", () => {
    const setup = createPairingSecret("explorer");
    expect(parseDeviceQr(formatExplorerQr(setup, WIFI))).toEqual({ type: "setup", setup, wifi: WIFI });
    expect(parseDeviceQr(formatWifiQr(WIFI))).toEqual({ type: "wifi", wifi: WIFI });
    expect(parseDeviceQr(formatWifiQr({ ssid: "offen", password: "" }))).toMatchObject({ wifi: { password: "" } });
  });

  it("stays small enough to scan", () => {
    const setup = createPairingSecret("explorer");
    expect(formatExplorerQr(setup, { ssid: "FRITZ!Box 7590", password: "12345678901234567890" }).length).toBeLessThan(100);
    expect(formatExplorerQr(setup, { ssid: "x".repeat(32), password: "y".repeat(63) }).length).toBeLessThan(180);
  });

  it("refuses anything else, game codes included until there are games", () => {
    const setup = createPairingSecret("explorer");
    const bad = [
      "",
      "https://dodi.app",
      "dodi1:g:abc",
      "dodi2:w:YQ:",
      formatExplorerQr(setup, WIFI).replace(setup.secret, "c2hvcnQ"),
      formatExplorerQr(setup, WIFI) + ":x",
      formatWifiQr({ ssid: "x".repeat(33), password: "" }),
    ];
    for (const code of bad) expect(parseDeviceQr(code), code).toBeNull();
    expect(isValidWifi({ ssid: "a", password: "short" })).toBe(false);
  });

  it("reads a globe code however it is typed, and never confuses look-alikes", () => {
    const setup = createPairingSecret("globe");
    const code = formatGlobeCode(setup);
    expect(code).toMatch(/^[A-Z1-9]{4}-[A-Z1-9]{4}-[A-Z1-9]{4}$/);
    expect(parseGlobeCode(code)).toEqual(setup);
    expect(parseGlobeCode(` ${code.toLowerCase().replaceAll("-", " ")} `)).toEqual(setup);
    for (const bad of ["", "ABCD-EFGH", "ABCD-EFGH-JKM0", "ABCD-EFGH-JKMO", "ABCD-EFGH-JKML"]) {
      expect(parseGlobeCode(bad), bad).toBeNull();
    }
  });
});

describe.each<PairedDeviceKind>(["explorer", "globe"])("pairing a %s", (kind) => {
  it("hands the key to the device that read the code", async () => {
    const setup = createPairingSecret(kind);
    const [app, device] = [await derivePairingKeys(setup), await derivePairingKeys({ ...setup })];
    const { keys, identity } = newDevice();
    const proof = proveDevice(device, setup, identity);
    expect(verifyDevice(app, setup, identity, proof)).toBe(true);

    const secret = randomBytes(32);
    const delivery = {
      deviceId: identity.deviceId,
      accountId: "acc",
      kidId: "mia",
      keyId: "kid-aaaaaaaa",
      wrap: wrapKeyForDevice(keys.kem.publicKey, secret),
    };
    const familyProof = proveDelivery(app.family, delivery);
    expect(verifyDelivery(device.family, delivery, familyProof)).toBe(true);
    expect(unwrapKeyWithDevice(keys.kem.secretKey, delivery.wrap)).toEqual(secret);
  });

  it("notices a platform that swaps the device's keys, the delivered key or who it is for", async () => {
    const setup = createPairingSecret(kind);
    const keys = await derivePairingKeys(setup);
    const { identity } = newDevice();
    const proof = proveDevice(keys, setup, identity);
    const attacker = newDevice().identity;
    expect(verifyDevice(keys, setup, attacker, proof)).toBe(false);
    expect(verifyDevice(keys, setup, { ...identity, kemPublicKey: attacker.kemPublicKey }, proof)).toBe(false);
    expect(verifyDevice(keys, setup, identity, "")).toBe(false);
    // A proof over keys the device never signed doesn't help either.
    const unsigned = { ...identity, kemPublicKey: attacker.kemPublicKey };
    expect(verifyDevice(keys, setup, unsigned, proveDevice(keys, setup, unsigned))).toBe(false);

    const wrapFor = () => wrapKeyForDevice(newDevice().keys.kem.publicKey, randomBytes(32));
    const delivery = { deviceId: "d", accountId: "a", kidId: "mia", keyId: "kid-aaaaaaaa", wrap: wrapFor() };
    const familyProof = proveDelivery(keys.family, delivery);
    for (const changed of [
      { ...delivery, wrap: wrapFor() },
      { ...delivery, kidId: "ben" },
      { ...delivery, accountId: "b" },
      { ...delivery, keyId: "k1" },
      { ...delivery, deviceId: "e" },
    ]) {
      expect(verifyDelivery(keys.family, changed, familyProof)).toBe(false);
    }
    // The device can't vouch for a key itself: the two proofs use different keys.
    expect(verifyDelivery(keys.family, delivery, proveDelivery(keys.device, delivery))).toBe(false);
  });

  it("rejects a mistyped or guessed secret", async () => {
    const setup = createPairingSecret(kind);
    const wrong = { ...createPairingSecret(kind), lookupId: setup.lookupId };
    const { identity } = newDevice();
    const proof = proveDevice(await derivePairingKeys(wrong), wrong, identity);
    expect(verifyDevice(await derivePairingKeys(setup), setup, identity, proof)).toBe(false);
  });
});

describe("the trust record", () => {
  it("only speaks for the device it was made for", () => {
    const record = { v: 1, deviceId: "d1", kemPublicKey: "k", kidId: "mia", familyProofKey: "p" };
    expect(readTrustRecord(record, "d1")).toEqual(record);
    expect(readTrustRecord(record, "d2")).toBeNull();
    expect(readTrustRecord({ ...record, v: 2 }, "d1")).toBeNull();
    expect(readTrustRecord(null, "d1")).toBeNull();
  });
});

describe("test vectors", () => {
  // Pinned bytes for other implementations (the explorer's firmware). A change
  // here means devices in the field stop understanding the app.
  it("match this implementation", async () => {
    const vectors = vectorFile as {
      pairings: Array<{
        setup: { kind: PairedDeviceKind; lookupId: string; secret: string };
        code: string;
        wifi?: { ssid: string; password: string };
        deviceProofKey: string;
        familyProofKey: string;
        device: DeviceIdentity;
        deviceProof: string;
        delivery: Parameters<typeof proveDelivery>[1];
        familyProof: string;
      }>;
      wifiCode: { wifi: { ssid: string; password: string }; code: string };
    };
    expect(vectors.pairings.map((p) => p.setup.kind)).toEqual(["explorer", "globe"]);
    for (const p of vectors.pairings) {
      const keys = await derivePairingKeys(p.setup);
      expect(toBase64Url(keys.device)).toBe(p.deviceProofKey);
      expect(toBase64Url(keys.family)).toBe(p.familyProofKey);
      expect(p.wifi ? formatExplorerQr(p.setup, p.wifi) : formatGlobeCode(p.setup)).toBe(p.code);
      expect(p.wifi ? parseDeviceQr(p.code) : parseGlobeCode(p.code)).toEqual(
        p.wifi ? { type: "setup", setup: p.setup, wifi: p.wifi } : p.setup,
      );
      expect(proveDevice(keys, p.setup, p.device)).toBe(p.deviceProof);
      expect(proveDelivery(keys.family, p.delivery)).toBe(p.familyProof);
    }
    expect(formatWifiQr(vectors.wifiCode.wifi)).toBe(vectors.wifiCode.code);
  });
});
