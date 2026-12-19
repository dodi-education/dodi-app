/**
 * The browser's media side of a call (`@dodi/calls` `CallMediaPort`), on
 * `livekit-client`: a room on the rtc server with frame encryption. The call
 * key reaches the library as text, from which every LiveKit SDK derives the
 * same frame key, so a browser and an Orb understand each other.
 *
 * What keeps a call private is the order in `connect`: the key is set and
 * encryption is switched on before the room is joined, and the microphone is
 * only published after that. Audio that arrives unencrypted is never played.
 *
 * The library is loaded on the first call, not with the page.
 */
import {
  CallMediaError,
  type CallMediaConnectOptions,
  type CallMediaConnection,
  type CallMediaPort,
} from "@dodi/calls/ports";

type RtcLibrary = typeof import("livekit-client");

/** Where the other end's audio plays. */
export interface CallAudioSink {
  add(element: HTMLMediaElement): void;
  remove(element: HTMLMediaElement): void;
}

export interface WebCallMediaOptions {
  loadRtc?: () => Promise<RtcLibrary>;
  /** The worker that encrypts and decrypts frames. It holds one room's state, so one per call. */
  createWorker?: () => Worker;
  /** The browser's microphone prompt. Rejects when there is none or the answer is no. */
  promptMicrophone?: () => Promise<void>;
  audioSink?: CallAudioSink;
}

const loadRtcLibrary = (): Promise<RtcLibrary> => import("livekit-client");

const createEncryptionWorker = (): Worker =>
  new Worker(new URL("livekit-client/e2ee-worker", import.meta.url));

/** Ask once and let go again: the room opens the microphone itself when it publishes. */
async function promptBrowserMicrophone(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const track of stream.getTracks()) track.stop();
}

/** Audio elements play without being visible; they are kept in the page so the browser keeps them alive. */
const pageAudioSink: CallAudioSink = {
  add: (element) => {
    element.hidden = true;
    document.body.appendChild(element);
  },
  remove: (element) => element.remove(),
};

export function createWebCallMedia(options: WebCallMediaOptions = {}): CallMediaPort {
  const loadRtc = options.loadRtc ?? loadRtcLibrary;
  const createWorker = options.createWorker ?? createEncryptionWorker;
  const promptMicrophone = options.promptMicrophone ?? promptBrowserMicrophone;
  const sink = options.audioSink ?? pageAudioSink;

  return {
    async isSupported(): Promise<boolean> {
      try {
        return (await loadRtc()).isE2EESupported();
      } catch {
        return false;
      }
    },

    async requestMicrophone(): Promise<void> {
      try {
        await promptMicrophone();
      } catch {
        throw new CallMediaError("microphone");
      }
    },

    async connect({ url, token, sharedKey, events }: CallMediaConnectOptions): Promise<CallMediaConnection> {
      let rtc: RtcLibrary;
      try {
        rtc = await loadRtc();
      } catch {
        throw new CallMediaError("connection");
      }
      if (!rtc.isE2EESupported()) throw new CallMediaError("unsupported");

      const worker = createWorker();
      const keyProvider = new rtc.ExternalE2EEKeyProvider();
      const room = new rtc.Room({ encryption: { keyProvider, worker } });
      const playing = new Map<unknown, HTMLMediaElement>();
      /** False from the moment this client leaves: nothing the room says afterwards counts. */
      let isOpen = true;

      const release = (): void => {
        for (const [track, element] of playing) {
          (track as { detach(): unknown }).detach();
          sink.remove(element);
        }
        playing.clear();
        worker.terminate();
      };
      const leave = async (): Promise<void> => {
        if (!isOpen) return;
        isOpen = false;
        release();
        await room.disconnect().catch(() => {});
      };

      room
        .on(rtc.RoomEvent.ParticipantConnected, () => {
          if (isOpen) events.onRemoteJoined();
        })
        .on(rtc.RoomEvent.ParticipantDisconnected, () => {
          if (isOpen) events.onRemoteLeft();
        })
        .on(rtc.RoomEvent.TrackSubscribed, (track, publication) => {
          if (!isOpen || track.kind !== rtc.Track.Kind.Audio) return;
          if (!publication.isEncrypted) {
            events.onEncryptionFailed();
            return;
          }
          const element = track.attach();
          sink.add(element);
          playing.set(track, element);
        })
        .on(rtc.RoomEvent.TrackUnsubscribed, (track) => {
          const element = playing.get(track);
          if (!element) return;
          track.detach();
          sink.remove(element);
          playing.delete(track);
        })
        .on(rtc.RoomEvent.EncryptionError, () => {
          if (isOpen) events.onEncryptionFailed();
        })
        .on(rtc.RoomEvent.Disconnected, () => {
          if (!isOpen) return;
          isOpen = false;
          release();
          events.onDisconnected();
        });

      try {
        await keyProvider.setKey(sharedKey);
        await room.setE2EEEnabled(true);
        await room.connect(url, token);
      } catch {
        await leave();
        throw new CallMediaError("connection");
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
      } catch {
        await leave();
        throw new CallMediaError("microphone");
      }
      // Browsers hold audio back until the page was interacted with; the tap on "Call" was that.
      void room.startAudio().catch(() => {});
      if (isOpen && room.remoteParticipants.size > 0) events.onRemoteJoined();

      return {
        async setMuted(isMuted: boolean): Promise<void> {
          if (isOpen) await room.localParticipant.setMicrophoneEnabled(!isMuted);
        },
        disconnect: leave,
      };
    },
  };
}
