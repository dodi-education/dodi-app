import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateVaultMasterKey } from "@dodi/crypto";
import {
  MAX_CALL_SECONDS,
  RING_POLL_SECONDS,
  RING_TIMEOUT_SECONDS,
  type CallJoin,
  type CallView,
  type StartCallRequest,
} from "@dodi/protocol/calls";
import { VaultSession } from "@dodi/vault";

import { openCallKey } from "./call-key";
import {
  CONNECT_TIMEOUT_SECONDS,
  LOCAL_RING_GRACE_SECONDS,
  MAX_ENCRYPTION_FAILURES,
  MAX_FAILED_READS,
  createOutgoingCall,
  type OutgoingCallStore,
} from "./outgoing-call";
import {
  CallMediaError,
  type CallApi,
  type CallMediaConnectOptions,
  type CallMediaPort,
  type StartCallResult,
} from "./ports";

const CALL_ID = "11111111-1111-4111-8111-111111111111";
const CALLER = "22222222-2222-4222-8222-222222222222";
const ORB = "33333333-3333-4333-8333-333333333333";
const TARGET = { clientId: ORB, name: "Mia" };

function callView(status: CallView["status"], sealed: string | null = null): CallView {
  return {
    id: CALL_ID,
    status,
    caller_client_id: CALLER,
    caller_kind: "browser",
    callee_client_ids: [ORB],
    sealed_call_key: sealed,
    created_at: "2026-12-18T10:00:00.000Z",
    answered_at: status === "answered" ? "2026-12-18T10:00:05.000Z" : null,
    ended_at: null,
  };
}

/** A promise the test settles by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Rig {
  call: OutgoingCallStore;
  vault: VaultSession;
  api: {
    started: StartCallRequest[];
    /** What POST /api/calls answers; replace to refuse or to hold the answer back. */
    start: (request: StartCallRequest) => Promise<StartCallResult>;
    /** What GET /api/calls/{id} answers next (null = unreadable). */
    status: CallView["status"] | null;
    reads: number;
    ended: string[];
  };
  media: {
    isSupported: boolean;
    isMicrophoneDenied: boolean;
    microphoneRequests: number;
    /** Replace to fail or to hold the join back. */
    connect: (options: CallMediaConnectOptions) => Promise<void>;
    connections: CallMediaConnectOptions[];
    muted: boolean[];
    disconnects: number;
    /** The room's events of the newest connection. */
    events(): CallMediaConnectOptions["events"];
  };
  clock: { now: number };
}

function createRig(): Rig {
  const vault = new VaultSession(generateVaultMasterKey());
  const clock = { now: 1_000_000 };
  const api: Rig["api"] = {
    started: [],
    start: async (request) => ({
      ok: true,
      join: { call: callView("ringing", request.sealed_call_key), rtc: { url: "wss://rtc.example", token: "token" } } satisfies CallJoin,
    }),
    status: "ringing",
    reads: 0,
    ended: [],
  };
  const media: Rig["media"] = {
    isSupported: true,
    isMicrophoneDenied: false,
    microphoneRequests: 0,
    connect: async () => {},
    connections: [],
    muted: [],
    disconnects: 0,
    events: () => media.connections[media.connections.length - 1]!.events,
  };
  const callApi: CallApi = {
    getConfig: async () => ({ is_enabled: true }),
    start: (request) => {
      api.started.push(request);
      return api.start(request);
    },
    get: async () => {
      api.reads += 1;
      return api.status ? callView(api.status) : null;
    },
    end: async (callId) => {
      api.ended.push(callId);
    },
  };
  const mediaPort: CallMediaPort = {
    isSupported: async () => media.isSupported,
    requestMicrophone: async () => {
      media.microphoneRequests += 1;
      if (media.isMicrophoneDenied) throw new CallMediaError("microphone");
    },
    connect: async (options) => {
      media.connections.push(options);
      await media.connect(options);
      return {
        setMuted: async (isMuted) => {
          media.muted.push(isMuted);
        },
        disconnect: async () => {
          media.disconnects += 1;
        },
      };
    },
  };
  const call = createOutgoingCall({
    api: callApi,
    media: mediaPort,
    session: async () => vault,
    now: () => clock.now,
  });
  return { call, vault, api, media, clock };
}

const state = (rig: Rig) => rig.call.getState();
const seconds = (n: number): Promise<unknown> => vi.advanceTimersByTimeAsync(n * 1000);

/** A call that rings and that this client has joined the room of. */
async function ringing(): Promise<Rig> {
  const rig = createRig();
  await state(rig).start(TARGET);
  expect(state(rig).phase).toBe("ringing");
  return rig;
}

async function connected(): Promise<Rig> {
  const rig = await ringing();
  rig.media.events().onRemoteJoined();
  expect(state(rig).phase).toBe("connected");
  return rig;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an outgoing call", () => {
  it("starts idle", () => {
    const rig = createRig();
    expect(state(rig)).toMatchObject({ phase: "idle", target: null, callId: null, reason: null, isMuted: false });
  });

  it("asks for the microphone, seals a fresh key for the family and rings the device", async () => {
    const rig = await ringing();
    expect(rig.media.microphoneRequests).toBe(1);
    expect(rig.api.started).toHaveLength(1);
    const { callee_client_id: callee, sealed_call_key: sealed } = rig.api.started[0]!;
    expect(callee).toBe(ORB);
    expect(sealed.startsWith("enc:v1:k1:")).toBe(true);

    // The room gets the very key that was sealed, as text, and only this client's own copy of it.
    const sharedKey = openCallKey(rig.vault, sealed);
    expect(sharedKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rig.media.connections[0]).toMatchObject({ url: "wss://rtc.example", token: "token", sharedKey });
    expect(state(rig)).toMatchObject({ phase: "ringing", callId: CALL_ID, target: TARGET });
  });

  it("uses a new key for every call", async () => {
    const first = await ringing();
    await state(first).hangUp();
    state(first).dismiss();
    await state(first).start(TARGET);
    const [a, b] = first.api.started.map((r) => openCallKey(first.vault, r.sealed_call_key));
    expect(a).not.toBe(b);
  });

  it("is connected once the device is in the room", async () => {
    const rig = await ringing();
    rig.clock.now = 2_000_000;
    rig.media.events().onRemoteJoined();
    expect(state(rig)).toMatchObject({ phase: "connected", connectedAt: 2_000_000, reason: null });

    // No more reads of the call, and the ring timeout is off.
    const reads = rig.api.reads;
    await seconds(RING_TIMEOUT_SECONDS + LOCAL_RING_GRACE_SECONDS + 10);
    expect(rig.api.reads).toBe(reads);
    expect(state(rig).phase).toBe("connected");
  });

  it("goes through connecting when the platform hears of the answer first", async () => {
    const rig = await ringing();
    rig.api.status = "answered";
    await seconds(RING_POLL_SECONDS);
    expect(state(rig).phase).toBe("connecting");
    rig.media.events().onRemoteJoined();
    expect(state(rig).phase).toBe("connected");
  });

  it("fails when the device answered but never reaches the room", async () => {
    const rig = await ringing();
    rig.api.status = "answered";
    await seconds(RING_POLL_SECONDS);
    await seconds(CONNECT_TIMEOUT_SECONDS);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "failed" });
    expect(rig.api.ended).toEqual([CALL_ID]);
    expect(rig.media.disconnects).toBe(1);
  });

  it.each([
    ["declined", "declined"],
    ["missed", "no_answer"],
    ["cancelled", "hung_up"],
    ["ended", "hung_up"],
  ] as const)("ends as the platform says: %s", async (status, reason) => {
    const rig = await ringing();
    rig.api.status = status;
    await seconds(RING_POLL_SECONDS);
    expect(state(rig)).toMatchObject({ phase: "ended", reason });
    // The platform already knows; the room is left.
    expect(rig.api.ended).toEqual([]);
    expect(rig.media.disconnects).toBe(1);
    // Nothing keeps running.
    const reads = rig.api.reads;
    await seconds(120);
    expect(rig.api.reads).toBe(reads);
  });

  it("gives up after the ring timeout and takes the call back", async () => {
    const rig = await ringing();
    await seconds(RING_TIMEOUT_SECONDS + LOCAL_RING_GRACE_SECONDS);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "no_answer" });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("reads the call every few seconds while it rings", async () => {
    const rig = await ringing();
    await seconds(RING_POLL_SECONDS * 3);
    expect(rig.api.reads).toBe(3);
  });

  it("survives a few unreadable answers, then fails", async () => {
    const rig = await ringing();
    rig.api.status = null;
    await seconds(RING_POLL_SECONDS * (MAX_FAILED_READS - 1));
    expect(state(rig).phase).toBe("ringing");
    rig.api.status = "ringing";
    await seconds(RING_POLL_SECONDS);
    rig.api.status = null;
    await seconds(RING_POLL_SECONDS * (MAX_FAILED_READS - 1));
    expect(state(rig).phase).toBe("ringing");
    await seconds(RING_POLL_SECONDS);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "failed" });
  });

  it("can be cancelled while it rings", async () => {
    const rig = await ringing();
    await state(rig).hangUp();
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
    expect(rig.api.ended).toEqual([CALL_ID]);
    expect(rig.media.disconnects).toBe(1);
  });

  it("can be hung up", async () => {
    const rig = await connected();
    await state(rig).hangUp();
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
    expect(rig.api.ended).toEqual([CALL_ID]);
    expect(rig.media.disconnects).toBe(1);
  });

  it("ends when the device leaves the room", async () => {
    const rig = await connected();
    rig.media.events().onRemoteLeft();
    await seconds(0);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("fails when the room is lost", async () => {
    const rig = await connected();
    rig.media.events().onDisconnected();
    await seconds(0);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "failed" });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("ends a call whose audio does not decrypt, but not for one stray frame", async () => {
    const rig = await connected();
    for (let i = 1; i < MAX_ENCRYPTION_FAILURES; i += 1) rig.media.events().onEncryptionFailed();
    expect(state(rig).phase).toBe("connected");
    rig.media.events().onEncryptionFailed();
    await seconds(0);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "failed" });
    expect(rig.media.disconnects).toBe(1);
  });

  it("ends by itself at the longest allowed length", async () => {
    const rig = await connected();
    await seconds(MAX_CALL_SECONDS);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("mutes at once, also when muted before the room was joined", async () => {
    const early = createRig();
    const join = deferred<void>();
    early.media.connect = () => join.promise;
    const starting = state(early).start(TARGET);
    await seconds(0);
    await state(early).setMuted(true);
    expect(state(early).isMuted).toBe(true);
    expect(early.media.muted).toEqual([]);
    join.resolve();
    await starting;
    expect(early.media.muted).toEqual([true]);

    const rig = await connected();
    await state(rig).setMuted(true);
    await state(rig).setMuted(false);
    expect(rig.media.muted).toEqual([true, false]);
    expect(state(rig).isMuted).toBe(false);
  });

  it("starts unmuted every time", async () => {
    const rig = await connected();
    await state(rig).setMuted(true);
    await state(rig).hangUp();
    await state(rig).start(TARGET);
    expect(state(rig).isMuted).toBe(false);
  });

  it("never calls from a client that cannot encrypt", async () => {
    const rig = createRig();
    rig.media.isSupported = false;
    await state(rig).start(TARGET);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "unsupported" });
    expect(rig.media.microphoneRequests).toBe(0);
    expect(rig.api.started).toEqual([]);
    expect(rig.media.connections).toEqual([]);
  });

  it("rings nobody without a microphone", async () => {
    const rig = createRig();
    rig.media.isMicrophoneDenied = true;
    await state(rig).start(TARGET);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "microphone" });
    expect(rig.api.started).toEqual([]);
  });

  it.each([
    ["not_reachable", "not_reachable"],
    ["not_enabled", "not_reachable"],
    ["busy", "busy"],
    ["unknown_client", "failed"],
    ["failed", "failed"],
  ] as const)("ends when the platform refuses: %s", async (code, reason) => {
    const rig = createRig();
    rig.api.start = async () => ({ ok: false, code });
    await state(rig).start(TARGET);
    expect(state(rig)).toMatchObject({ phase: "ended", reason, callId: null });
    expect(rig.media.connections).toEqual([]);
    expect(rig.api.ended).toEqual([]);
  });

  it("fails when the vault cannot seal the key", async () => {
    const vault = new VaultSession(generateVaultMasterKey());
    const rig = createRig();
    const call = createOutgoingCall({
      api: { ...rigApi(rig), start: async () => ({ ok: false, code: "failed" }) },
      media: { isSupported: async () => true, requestMicrophone: async () => {}, connect: async () => Promise.reject(new Error("unused")) },
      session: async () => {
        vault.lock();
        throw new Error("vault_locked");
      },
    });
    await call.getState().start(TARGET);
    expect(call.getState()).toMatchObject({ phase: "ended", reason: "failed" });
  });

  it("takes the call back when the room cannot be joined", async () => {
    const rig = createRig();
    rig.media.connect = async () => {
      throw new CallMediaError("connection");
    };
    await state(rig).start(TARGET);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "failed", callId: CALL_ID });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it.each([
    ["unsupported", "unsupported"],
    ["microphone", "microphone"],
  ] as const)("says why the room could not be joined: %s", async (code, reason) => {
    const rig = createRig();
    rig.media.connect = async () => {
      throw new CallMediaError(code);
    };
    await state(rig).start(TARGET);
    expect(state(rig)).toMatchObject({ phase: "ended", reason });
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("takes the call back when it was hung up while the platform was asked", async () => {
    const rig = createRig();
    const answer = deferred<StartCallResult>();
    rig.api.start = () => answer.promise;
    const starting = state(rig).start(TARGET);
    await seconds(0);
    expect(state(rig).phase).toBe("starting");

    await state(rig).hangUp();
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
    answer.resolve({
      ok: true,
      join: { call: callView("ringing", "enc:v1:k1:a:b"), rtc: { url: "wss://rtc.example", token: "token" } },
    });
    await starting;
    expect(rig.api.ended).toEqual([CALL_ID]);
    expect(rig.media.connections).toEqual([]);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
  });

  it("leaves the room when it was hung up while joining", async () => {
    const rig = createRig();
    const join = deferred<void>();
    rig.media.connect = () => join.promise;
    const starting = state(rig).start(TARGET);
    await seconds(0);
    expect(state(rig).phase).toBe("ringing");

    await state(rig).hangUp();
    expect(rig.api.ended).toEqual([CALL_ID]);
    join.resolve();
    await starting;
    expect(rig.media.disconnects).toBe(1);
    expect(state(rig)).toMatchObject({ phase: "ended", reason: "hung_up" });
  });

  it("is connected even when the device is in the room before this client finished joining", async () => {
    const rig = createRig();
    const join = deferred<void>();
    rig.media.connect = () => join.promise;
    const starting = state(rig).start(TARGET);
    await seconds(0);
    rig.media.events().onRemoteJoined();
    expect(state(rig).phase).toBe("connected");
    join.resolve();
    await starting;
    expect(state(rig).phase).toBe("connected");
    await state(rig).hangUp();
    expect(rig.media.disconnects).toBe(1);
  });

  it("places one call at a time", async () => {
    const rig = await ringing();
    await state(rig).start({ clientId: CALLER, name: "Other" });
    expect(rig.api.started).toHaveLength(1);
    expect(state(rig).target).toEqual(TARGET);
  });

  it("ignores what an ended call's room still says", async () => {
    const rig = await connected();
    const old = rig.media.events();
    await state(rig).hangUp();
    await state(rig).start(TARGET);
    expect(state(rig).phase).toBe("ringing");
    old.onRemoteJoined();
    old.onRemoteLeft();
    old.onDisconnected();
    await seconds(0);
    expect(state(rig).phase).toBe("ringing");
  });

  it("is dismissed back to idle only once it is over", async () => {
    const rig = await connected();
    state(rig).dismiss();
    expect(state(rig).phase).toBe("connected");
    await state(rig).hangUp();
    state(rig).dismiss();
    expect(state(rig)).toMatchObject({ phase: "idle", target: null, callId: null, reason: null, connectedAt: null });
  });

  it("is ended and forgotten on reset", async () => {
    const rig = await connected();
    await state(rig).reset();
    expect(state(rig)).toMatchObject({ phase: "idle", target: null, callId: null });
    expect(rig.api.ended).toEqual([CALL_ID]);
    expect(rig.media.disconnects).toBe(1);

    await state(rig).reset();
    expect(rig.api.ended).toEqual([CALL_ID]);
  });

  it("does nothing on hang up when there is no call", async () => {
    const rig = createRig();
    await state(rig).hangUp();
    expect(state(rig).phase).toBe("idle");
    expect(rig.api.ended).toEqual([]);
  });
});

/** The rig's platform routes as a `CallApi` (for a store built by hand). */
function rigApi(rig: Rig): CallApi {
  return {
    getConfig: async () => ({ is_enabled: true }),
    start: (request) => rig.api.start(request),
    get: async () => (rig.api.status ? callView(rig.api.status) : null),
    end: async (callId) => {
      rig.api.ended.push(callId);
    },
  };
}
