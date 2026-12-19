/**
 * A call a parent places from the app to a paired device (an Orb). Outgoing
 * only: the app itself cannot be called.
 *
 * The call lives in this store, not in a screen, so it survives moving around
 * the app. One call per client; a second `start` while one is under way is
 * ignored.
 *
 *   idle → starting → ringing → connecting → connected → ended → idle
 *
 *   starting    asking for the microphone, sealing the call key, POST /api/calls
 *   ringing     the device rings; this client is already in the room, waiting
 *   connecting  the platform says "answered", the device is not in the room yet
 *   connected   the device joined the room: both hear each other
 *   ended       with a reason, until the screen dismisses it
 *
 * The device joining the room is what counts as "accepted". The platform is
 * read every few seconds while it rings, for the outcomes that never reach the
 * room: declined, not answered.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

import {
  MAX_CALL_SECONDS,
  RING_POLL_SECONDS,
  RING_TIMEOUT_SECONDS,
  type CallView,
} from "@dodi/protocol/calls";

import { createCallKey, type CallKeySealer } from "./call-key";
import {
  isCallMediaError,
  type CallApi,
  type CallMediaConnection,
  type CallMediaPort,
  type StartCallRefusal,
} from "./ports";

export type OutgoingCallPhase = "idle" | "starting" | "ringing" | "connecting" | "connected" | "ended";

export type CallEndReason =
  /** Someone at the device said no, or the device could not ring. */
  | "declined"
  /** The platform would not start the call: the device is off, busy, or calls are off. */
  | "not_reachable"
  /** It rang and nobody answered. */
  | "no_answer"
  /** One of the two ended the call. */
  | "hung_up"
  /** This client is already in a call. */
  | "busy"
  /** No microphone, or no permission to use it. */
  | "microphone"
  /** This client cannot encrypt audio, so it does not call. */
  | "unsupported"
  | "failed";

/** The device being called, as the screen names it. */
export interface CallTargetRef {
  clientId: string;
  name: string;
}

export interface OutgoingCallState {
  phase: OutgoingCallPhase;
  target: CallTargetRef | null;
  callId: string | null;
  /** Why the call is over. Set while `phase` is `ended`. */
  reason: CallEndReason | null;
  isMuted: boolean;
  /** When the device joined (ms since epoch), for the call's duration. */
  connectedAt: number | null;
  /** Call a device. Ignored while a call is under way. */
  start: (target: CallTargetRef) => Promise<void>;
  /** Cancel while it rings, hang up once connected. */
  hangUp: () => Promise<void>;
  setMuted: (isMuted: boolean) => Promise<void>;
  /** Leave the `ended` state. */
  dismiss: () => void;
  /** Sign-out, another account: end whatever is under way and forget it. */
  reset: () => Promise<void>;
}

export type OutgoingCallStore = StoreApi<OutgoingCallState>;

export interface OutgoingCallPorts {
  api: CallApi;
  media: CallMediaPort;
  /** The unlocked vault, which seals the call key under the family key. */
  session: () => Promise<CallKeySealer>;
  now?: () => number;
}

/** Past the platform's own ring timeout, so its "missed" normally comes first. */
export const LOCAL_RING_GRACE_SECONDS = 5;
/** How long the device may take to reach the room after it answered. */
export const CONNECT_TIMEOUT_SECONDS = 20;
/** Reads of the call that may fail in a row while it rings before the call is given up. */
export const MAX_FAILED_READS = 5;
/** Audio frames that may fail to decrypt before the call is ended (a stray one is no proof of a wrong key). */
export const MAX_ENCRYPTION_FAILURES = 5;

const REFUSAL_REASONS: Record<StartCallRefusal, CallEndReason> = {
  not_enabled: "not_reachable",
  not_reachable: "not_reachable",
  busy: "busy",
  unknown_client: "failed",
  failed: "failed",
};

/** Final statuses of a call, as the caller is told about them. */
const STATUS_REASONS: Partial<Record<CallView["status"], CallEndReason>> = {
  declined: "declined",
  missed: "no_answer",
  cancelled: "hung_up",
  ended: "hung_up",
};

const IDLE = {
  phase: "idle",
  target: null,
  callId: null,
  reason: null,
  isMuted: false,
  connectedAt: null,
} as const satisfies Partial<OutgoingCallState>;

export function isCallUnderWay(phase: OutgoingCallPhase): boolean {
  return phase !== "idle" && phase !== "ended";
}

export function createOutgoingCall(ports: OutgoingCallPorts): OutgoingCallStore {
  const { api, media } = ports;
  const now = ports.now ?? Date.now;

  /** Changes whenever a call starts or ends, so late answers of an old one are dropped. */
  let generation = 0;
  let connection: CallMediaConnection | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let ringTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let isReading = false;
  let failedReads = 0;
  let encryptionFailures = 0;

  function clearTimers(): void {
    if (pollTimer) clearInterval(pollTimer);
    if (ringTimer) clearTimeout(ringTimer);
    if (connectTimer) clearTimeout(connectTimer);
    if (maxTimer) clearTimeout(maxTimer);
    pollTimer = ringTimer = connectTimer = maxTimer = null;
  }

  return createStore<OutgoingCallState>()((set, get) => {
    /**
     * End the call of `mine`. `tellPlatform`: the platform does not know yet
     * (it does when the end was read from it). The state changes at once; the
     * clean-up behind it never fails the caller.
     */
    async function finish(mine: number, reason: CallEndReason, tellPlatform: boolean): Promise<void> {
      if (mine !== generation) return;
      generation += 1;
      clearTimers();
      const { callId } = get();
      const open = connection;
      connection = null;
      set({ phase: "ended", reason });
      await Promise.allSettled([
        open ? open.disconnect() : Promise.resolve(),
        tellPlatform && callId ? api.end(callId) : Promise.resolve(),
      ]);
    }

    function onConnected(mine: number): void {
      if (mine !== generation) return;
      const { phase } = get();
      if (phase !== "ringing" && phase !== "connecting") return;
      clearTimers();
      set({ phase: "connected", connectedAt: now() });
      maxTimer = setTimeout(() => void finish(mine, "hung_up", true), MAX_CALL_SECONDS * 1000);
    }

    async function readCall(mine: number, callId: string): Promise<void> {
      if (isReading) return;
      isReading = true;
      try {
        const call = await api.get(callId);
        if (mine !== generation) return;
        if (!call) {
          failedReads += 1;
          if (failedReads >= MAX_FAILED_READS) await finish(mine, "failed", true);
          return;
        }
        failedReads = 0;
        const over = STATUS_REASONS[call.status];
        if (over) {
          await finish(mine, over, false);
          return;
        }
        if (call.status === "answered" && get().phase === "ringing") {
          if (ringTimer) clearTimeout(ringTimer);
          ringTimer = null;
          set({ phase: "connecting" });
          connectTimer = setTimeout(() => void finish(mine, "failed", true), CONNECT_TIMEOUT_SECONDS * 1000);
        }
      } finally {
        isReading = false;
      }
    }

    return {
      ...IDLE,

      start: async (target) => {
        if (isCallUnderWay(get().phase)) return;
        generation += 1;
        const mine = generation;
        failedReads = 0;
        encryptionFailures = 0;
        isReading = false;
        set({ ...IDLE, phase: "starting", target });

        try {
          if (!(await media.isSupported())) {
            await finish(mine, "unsupported", false);
            return;
          }
          if (mine !== generation) return;
          try {
            await media.requestMicrophone();
          } catch {
            await finish(mine, "microphone", false);
            return;
          }
          if (mine !== generation) return;

          const key = createCallKey(await ports.session());
          if (mine !== generation) return;
          const started = await api.start({ callee_client_id: target.clientId, sealed_call_key: key.sealed });
          if (mine !== generation) {
            // Hung up while the platform was asked: take the call back.
            if (started.ok) await api.end(started.join.call.id);
            return;
          }
          if (!started.ok) {
            await finish(mine, REFUSAL_REASONS[started.code], false);
            return;
          }

          const { call, rtc } = started.join;
          set({ phase: "ringing", callId: call.id });
          ringTimer = setTimeout(
            () => void finish(mine, "no_answer", true),
            (RING_TIMEOUT_SECONDS + LOCAL_RING_GRACE_SECONDS) * 1000,
          );
          pollTimer = setInterval(() => void readCall(mine, call.id), RING_POLL_SECONDS * 1000);

          const joined = await media.connect({
            url: rtc.url,
            token: rtc.token,
            sharedKey: key.sharedKey,
            events: {
              onRemoteJoined: () => onConnected(mine),
              onRemoteLeft: () => {
                if (get().phase === "connected") void finish(mine, "hung_up", true);
              },
              onDisconnected: () => void finish(mine, "failed", true),
              onEncryptionFailed: () => {
                encryptionFailures += 1;
                if (encryptionFailures >= MAX_ENCRYPTION_FAILURES) void finish(mine, "failed", true);
              },
            },
          });
          if (mine !== generation) {
            await joined.disconnect().catch(() => {});
            return;
          }
          connection = joined;
          if (get().isMuted) await joined.setMuted(true).catch(() => {});
        } catch (error) {
          const reason: CallEndReason = isCallMediaError(error)
            ? error.code === "unsupported"
              ? "unsupported"
              : error.code === "microphone"
                ? "microphone"
                : "failed"
            : "failed";
          await finish(mine, reason, true);
        }
      },

      hangUp: async () => {
        if (!isCallUnderWay(get().phase)) return;
        await finish(generation, "hung_up", true);
      },

      setMuted: async (isMuted) => {
        set({ isMuted });
        if (connection) await connection.setMuted(isMuted).catch(() => {});
      },

      dismiss: () => {
        if (get().phase === "ended") set({ ...IDLE });
      },

      reset: async () => {
        if (isCallUnderWay(get().phase)) await finish(generation, "hung_up", true);
        set({ ...IDLE });
      },
    };
  });
}
