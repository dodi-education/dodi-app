/**
 * The signed-in line to the platform (docs/device-protocol.md, "Signing in").
 * Only one thing makes the hub forget the family: an answer with the code
 * DEVICE_UNPAIRED. Every other failure is a failure and nothing more.
 */
import { deriveDeviceKeyPairsFromSeed, fromBase64Url, sign, toBase64Url, utf8ToBytes } from "@dodi/crypto";
import { DodiClient } from "@dodi/protocol/client";

import type { StoredIdentity } from "./store";

/** Bearers last 15 minutes; get a new one a minute early. */
const TOKEN_REFRESH_MS = 14 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

/** A parent removed this device. */
export class DeviceUnpairedError extends Error {
  constructor() {
    super("This device was removed");
    this.name = "DeviceUnpairedError";
  }
}

export interface Connection {
  client: DodiClient;
  /** A valid bearer, also for dodi AI. */
  getToken(): Promise<string>;
  /** Sign in again now: the sure way to learn whether the device is still paired. */
  confirmPaired(): Promise<void>;
}

export interface ConnectionOptions {
  apiUrl: string;
  identity: StoredIdentity;
  onUnpaired: () => void;
  fetch?: typeof fetch;
  now?: () => number;
}

export async function isUnpairedAnswer(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  const body = (await res.clone().json().catch(() => null)) as { code?: string } | null;
  return body?.code === "DEVICE_UNPAIRED";
}

/** Requests without a limit hang forever when Wi-Fi goes away. Streams bring their own signal. */
export function withTimeout(fetchImpl: typeof fetch): typeof fetch {
  return (input, init) => fetchImpl(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

export function createConnection(options: ConnectionOptions): Connection {
  const { apiUrl, identity, onUnpaired } = options;
  const now = options.now ?? Date.now;
  const request = withTimeout(options.fetch ?? fetch);
  const keys = deriveDeviceKeyPairsFromSeed(fromBase64Url(identity.seed));
  let token: { value: string; at: number } | null = null;
  let signingIn: Promise<string> | null = null;

  const post = async (path: string, body: unknown): Promise<Response> => {
    const res = await request(`${apiUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (await isUnpairedAnswer(res)) {
      onUnpaired();
      throw new DeviceUnpairedError();
    }
    if (!res.ok) throw new Error(`${path} failed (${res.status})`);
    return res;
  };

  async function signIn(): Promise<string> {
    const { deviceId } = identity;
    const challenge = await post("/api/authorized-clients/challenge", { deviceId });
    const { nonce } = (await challenge.json()) as { nonce: string };
    const signature = toBase64Url(sign(keys.sign.secretKey, utf8ToBytes(nonce)));
    const answer = await post("/api/authorized-clients/token", { deviceId, nonce, signature });
    const value = ((await answer.json()) as { token: string }).token;
    token = { value, at: now() };
    return value;
  }

  function getToken(): Promise<string> {
    if (token && now() - token.at < TOKEN_REFRESH_MS) return Promise.resolve(token.value);
    signingIn ??= signIn().finally(() => {
      signingIn = null;
    });
    return signingIn;
  }

  /** Looks at every 401: removed for good, or just a bearer that ran out early. */
  const checkedFetch: typeof fetch = async (input, init) => {
    const res = await request(input, init);
    if (res.status !== 401) return res;
    if (await isUnpairedAnswer(res)) {
      onUnpaired();
      throw new DeviceUnpairedError();
    }
    token = null;
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${await getToken()}`);
    return request(input, { ...init, headers });
  };

  return {
    client: new DodiClient({ baseUrl: apiUrl, fetch: checkedFetch, auth: { kind: "bearer", getToken } }),
    getToken,
    async confirmPaired() {
      token = null;
      await getToken();
    },
  };
}
