/**
 * Behavioural contract for the media port of a call (`ports.ts`), run by each
 * client against its own adapter. The cases are what the call relies on, and
 * above all what keeps a call private: the key is set and encryption is on
 * before the room is joined, the microphone is only published after that, and
 * audio that is not encrypted with the call key is never played.
 *
 * No rtc stack runs under Node, so the adapters are driven on the fake
 * exported here: the parts of `livekit-client` they use (the web's adapter and
 * the app's both build on that library's `Room`), with a log of what was done
 * in which order and a remote end the test controls.
 */
import { describe, expect, it } from "vitest";

import { isCallMediaError, type CallMediaConnection, type CallMediaEvents, type CallMediaPort } from "./ports";

// ---------------------------------------------------------------------------
// Fake rtc library
// ---------------------------------------------------------------------------

type Listener = (...args: unknown[]) => void;

export interface FakeRemoteTrack {
  kind: "audio";
  /** Whether the adapter is playing it. */
  isAttached: boolean;
  attach(): unknown;
  detach(): unknown[];
}

export interface FakeRtc {
  /**
   * What the adapter hands its `import("livekit-client")` to. Cast it to the
   * library's type: it has the members the adapters use and nothing else.
   */
  module: {
    Room: new (options?: unknown) => unknown;
    RoomEvent: Record<string, string>;
    Track: { Kind: { Audio: string } };
    ExternalE2EEKeyProvider: new () => unknown;
    isE2EESupported: () => boolean;
  };
  /** A worker for the adapter's `createWorker`. */
  createWorker(): unknown;
  /** Everything the adapter did, in order. */
  log: string[];
  /** Whether the library says this client can encrypt frames. */
  isSupported: boolean;
  /** Make the next `Room.connect` reject. */
  failConnect: boolean;
  /** Make publishing the microphone reject. */
  failMicrophone: boolean;
  /** The other end is in the room before this client joins. */
  isRemotePresent: boolean;
  /** Rooms the adapter created. */
  roomCount: number;
  remote: {
    join(): void;
    leave(): void;
    /** The other end starts sending audio. `isEncrypted: false` is plain audio. */
    publishAudio(options: { isEncrypted: boolean }): FakeRemoteTrack;
    /** A frame that does not decrypt with the call key. */
    failDecryption(): void;
  };
  /** The room goes away under the client (network, server). */
  dropRoom(): void;
}

export function createFakeRtc(): FakeRtc {
  const log: string[] = [];
  const listeners = new Map<string, Set<Listener>>();
  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
  };
  const REMOTE = { identity: "remote" };

  const RoomEvent = {
    ParticipantConnected: "participantConnected",
    ParticipantDisconnected: "participantDisconnected",
    TrackSubscribed: "trackSubscribed",
    TrackUnsubscribed: "trackUnsubscribed",
    Disconnected: "disconnected",
    EncryptionError: "encryptionError",
  };

  const fake: FakeRtc = {
    log,
    isSupported: true,
    failConnect: false,
    failMicrophone: false,
    isRemotePresent: false,
    roomCount: 0,
    createWorker: () => ({ terminate: () => void log.push("worker:terminated") }),
    module: {
      RoomEvent,
      Track: { Kind: { Audio: "audio" } },
      isE2EESupported: () => fake.isSupported,
      ExternalE2EEKeyProvider: class {
        async setKey(key: unknown): Promise<void> {
          log.push(typeof key === "string" ? `key:${key}` : "key:not-a-string");
        }
      },
      Room: class {
        readonly remoteParticipants = new Map<string, unknown>();
        readonly localParticipant = {
          setMicrophoneEnabled: async (isEnabled: boolean): Promise<void> => {
            if (isEnabled && fake.failMicrophone) throw new Error("no microphone");
            log.push(`microphone:${isEnabled ? "on" : "off"}`);
          },
        };

        constructor(options?: unknown) {
          fake.roomCount += 1;
          const encryption = (options as { encryption?: { keyProvider?: unknown; worker?: unknown } } | undefined)
            ?.encryption;
          log.push(encryption?.keyProvider && encryption.worker ? "room:encrypted" : "room:plain");
        }

        on(event: string, listener: Listener): this {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(listener);
          return this;
        }

        off(event: string, listener: Listener): this {
          listeners.get(event)?.delete(listener);
          return this;
        }

        removeAllListeners(): this {
          listeners.clear();
          return this;
        }

        async setE2EEEnabled(isEnabled: boolean): Promise<void> {
          log.push(`encryption:${isEnabled ? "on" : "off"}`);
        }

        async connect(url: string, token: string): Promise<void> {
          if (fake.failConnect) throw new Error("no route to the room");
          log.push(`connect:${url}:${token}`);
          if (fake.isRemotePresent) this.remoteParticipants.set(REMOTE.identity, REMOTE);
        }

        async startAudio(): Promise<void> {}

        async disconnect(): Promise<void> {
          log.push("disconnect");
          // The library reports its own disconnect too; an adapter must not pass that on.
          emit(RoomEvent.Disconnected);
        }
      },
    },
    remote: {
      join: () => emit(RoomEvent.ParticipantConnected, REMOTE),
      leave: () => emit(RoomEvent.ParticipantDisconnected, REMOTE),
      publishAudio: ({ isEncrypted }) => {
        const element = {};
        const track: FakeRemoteTrack = {
          kind: "audio",
          isAttached: false,
          attach: () => {
            track.isAttached = true;
            return element;
          },
          detach: () => {
            track.isAttached = false;
            return [element];
          },
        };
        emit(RoomEvent.TrackSubscribed, track, { isEncrypted }, REMOTE);
        return track;
      },
      failDecryption: () => emit(RoomEvent.EncryptionError, new Error("decryption failed"), REMOTE),
    },
    dropRoom: () => emit(RoomEvent.Disconnected),
  };
  return fake;
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

export interface CallMediaHarness {
  port: CallMediaPort;
  /** Make the platform's microphone prompt answer "no" from now on. */
  denyMicrophone(): void;
}

interface Heard {
  joined: number;
  left: number;
  disconnected: number;
  encryptionFailed: number;
}

function listen(): { heard: Heard; events: CallMediaEvents } {
  const heard: Heard = { joined: 0, left: 0, disconnected: 0, encryptionFailed: 0 };
  return {
    heard,
    events: {
      onRemoteJoined: () => void (heard.joined += 1),
      onRemoteLeft: () => void (heard.left += 1),
      onDisconnected: () => void (heard.disconnected += 1),
      onEncryptionFailed: () => void (heard.encryptionFailed += 1),
    },
  };
}

const ROOM = { url: "wss://rtc.example", token: "room-token", sharedKey: "the-call-key" };

/** Run the media port contract against one client's adapter, built on `fake`. */
export function describeCallMediaContract(name: string, setup: (fake: FakeRtc) => CallMediaHarness): void {
  describe(`call media port: ${name}`, () => {
    async function connected(): Promise<{
      fake: FakeRtc;
      heard: Heard;
      connection: CallMediaConnection;
    }> {
      const fake = createFakeRtc();
      const { port } = setup(fake);
      const { heard, events } = listen();
      const connection = await port.connect({ ...ROOM, events });
      return { fake, heard, connection };
    }

    it("says whether this client can encrypt, and never joins a room when it cannot", async () => {
      const fake = createFakeRtc();
      const { port } = setup(fake);
      expect(await port.isSupported()).toBe(true);

      fake.isSupported = false;
      expect(await port.isSupported()).toBe(false);
      const error = await port.connect({ ...ROOM, events: listen().events }).catch((e: unknown) => e);
      expect(isCallMediaError(error) && error.code).toBe("unsupported");
      expect(fake.roomCount).toBe(0);
      expect(fake.log).toEqual([]);
    });

    it("sets the key and turns encryption on before joining, and only then opens the microphone", async () => {
      const { fake } = await connected();
      expect(fake.log).toEqual([
        "room:encrypted",
        "key:the-call-key",
        "encryption:on",
        "connect:wss://rtc.example:room-token",
        "microphone:on",
      ]);
    });

    it("reports the other end joining, also when it was there first", async () => {
      const later = await connected();
      expect(later.heard.joined).toBe(0);
      later.fake.remote.join();
      expect(later.heard.joined).toBe(1);

      const fake = createFakeRtc();
      fake.isRemotePresent = true;
      const { heard, events } = listen();
      await setup(fake).port.connect({ ...ROOM, events });
      expect(heard.joined).toBe(1);
    });

    it("reports the other end leaving", async () => {
      const { fake, heard } = await connected();
      fake.remote.join();
      fake.remote.leave();
      expect(heard).toMatchObject({ joined: 1, left: 1, disconnected: 0 });
    });

    it("plays encrypted audio and never plays plain audio", async () => {
      const { fake, heard } = await connected();
      fake.remote.join();
      expect(fake.remote.publishAudio({ isEncrypted: true }).isAttached).toBe(true);
      expect(heard.encryptionFailed).toBe(0);

      expect(fake.remote.publishAudio({ isEncrypted: false }).isAttached).toBe(false);
      expect(heard.encryptionFailed).toBe(1);
    });

    it("reports audio that does not decrypt with the call key", async () => {
      const { fake, heard } = await connected();
      fake.remote.failDecryption();
      expect(heard.encryptionFailed).toBe(1);
    });

    it("mutes and unmutes the microphone", async () => {
      const { fake, connection } = await connected();
      await connection.setMuted(true);
      await connection.setMuted(false);
      expect(fake.log.slice(-2)).toEqual(["microphone:off", "microphone:on"]);
    });

    it("reports a lost room, but not its own leaving", async () => {
      const lost = await connected();
      lost.fake.dropRoom();
      expect(lost.heard.disconnected).toBe(1);

      const left = await connected();
      const track = left.fake.remote.publishAudio({ isEncrypted: true });
      await left.connection.disconnect();
      expect(left.heard.disconnected).toBe(0);
      expect(left.fake.log).toContain("disconnect");
      expect(left.fake.log).toContain("worker:terminated");
      expect(track.isAttached).toBe(false);

      // Nothing the room does afterwards reaches the call.
      left.fake.remote.join();
      left.fake.remote.leave();
      expect(left.heard).toMatchObject({ joined: 0, left: 0, disconnected: 0 });
    });

    it("leaves nothing behind when the room cannot be joined", async () => {
      const fake = createFakeRtc();
      fake.failConnect = true;
      const { heard, events } = listen();
      const error = await setup(fake).port.connect({ ...ROOM, events }).catch((e: unknown) => e);
      expect(isCallMediaError(error) && error.code).toBe("connection");
      expect(fake.log).toContain("worker:terminated");
      expect(fake.log).not.toContain("microphone:on");
      expect(heard.disconnected).toBe(0);
    });

    it("leaves the room when the microphone cannot be opened", async () => {
      const fake = createFakeRtc();
      fake.failMicrophone = true;
      const error = await setup(fake).port.connect({ ...ROOM, events: listen().events }).catch((e: unknown) => e);
      expect(isCallMediaError(error) && error.code).toBe("microphone");
      expect(fake.log).toContain("disconnect");
      expect(fake.log).toContain("worker:terminated");
    });

    it("asks for the microphone, and says so when the answer is no", async () => {
      const fake = createFakeRtc();
      const harness = setup(fake);
      await expect(harness.port.requestMicrophone()).resolves.toBeUndefined();
      harness.denyMicrophone();
      const error = await harness.port.requestMicrophone().catch((e: unknown) => e);
      expect(isCallMediaError(error) && error.code).toBe("microphone");
      expect(fake.roomCount).toBe(0);
    });
  });
}
