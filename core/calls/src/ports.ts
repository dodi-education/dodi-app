/**
 * What a client plugs into the call logic: the rtc library that carries the
 * audio, and the platform routes. The state machine (`outgoing-call.ts`) is
 * the same on web and in the app.
 */
import type { CallJoin, CallView, CallsConfig, StartCallRequest } from "@dodi/protocol/calls";

/** Why the media side of a call could not start. */
export type CallMediaErrorCode =
  /** This client cannot encrypt audio frames. It must not call at all. */
  | "unsupported"
  /** No microphone, or the person said no. */
  | "microphone"
  /** The room could not be joined. */
  | "connection";

export class CallMediaError extends Error {
  constructor(readonly code: CallMediaErrorCode, message?: string) {
    super(message ?? code);
    this.name = "CallMediaError";
  }
}

export function isCallMediaError(error: unknown): error is CallMediaError {
  return error instanceof CallMediaError;
}

/** What the room tells the call. Each may fire at any time after `connect` was called. */
export interface CallMediaEvents {
  /** The other end is in the room: the call was accepted. */
  onRemoteJoined(): void;
  /** The other end left the room. */
  onRemoteLeft(): void;
  /** The room was lost without `disconnect` being called. */
  onDisconnected(): void;
  /**
   * The other end sent audio that is not encrypted with the call key (plain,
   * or under another key). Such audio is never played.
   */
  onEncryptionFailed(): void;
}

export interface CallMediaConnectOptions {
  /** WebSocket URL of the rtc server. */
  url: string;
  /** Opens the room of this call for this client. */
  token: string;
  /** The call key as text. Every frame is encrypted with a key derived from it. */
  sharedKey: string;
  events: CallMediaEvents;
}

/** This client's place in the room of one call. */
export interface CallMediaConnection {
  /** Stop or resume sending the microphone. */
  setMuted(isMuted: boolean): Promise<void>;
  /** Leave the room and release the microphone. Never reports `onDisconnected`. */
  disconnect(): Promise<void>;
}

export interface CallMediaPort {
  /** Whether this client can encrypt audio frames. One that cannot never calls. */
  isSupported(): Promise<boolean>;
  /**
   * Ask for the microphone, on the person's tap and before anything rings.
   * Rejects with `CallMediaError("microphone")`.
   */
  requestMicrophone(): Promise<void>;
  /**
   * Join the room with frame encryption on and the microphone published.
   * Nothing is ever sent or played unencrypted. Rejects with a `CallMediaError`
   * and leaves nothing behind.
   */
  connect(options: CallMediaConnectOptions): Promise<CallMediaConnection>;
}

/** Why the platform refused to start a call. */
export type StartCallRefusal =
  /** Calls are switched off. */
  | "not_enabled"
  /** This client is already in a call. */
  | "busy"
  /** The device cannot be called right now, whatever the reason. */
  | "not_reachable"
  /** The platform does not know this install (it never registered under Access). */
  | "unknown_client"
  | "failed";

export type StartCallResult = { ok: true; join: CallJoin } | { ok: false; code: StartCallRefusal };

/** The call routes a parent's client uses. */
export interface CallApi {
  /** Whether calls are offered at all. `is_enabled: false` when it can't be loaded. */
  getConfig(): Promise<CallsConfig>;
  start(request: StartCallRequest): Promise<StartCallResult>;
  /** The call as the platform sees it, or null when it can't be read right now. */
  get(callId: string): Promise<CallView | null>;
  /** Cancel or hang up. `keepalive`: let the request outlive a closing page. Never rejects. */
  end(callId: string, options?: { keepalive?: boolean }): Promise<void>;
}
