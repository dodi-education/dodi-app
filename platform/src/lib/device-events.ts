/**
 * The live channel to dodi devices: what the database announces on
 * `device_events` (triggers of 20261217130000_device_events) goes to the
 * devices that keep GET /api/authorized-clients/self/events open.
 *
 * One connection per process listens. When it drops, nothing is known about
 * the time in between, so every connected device is told to look again.
 */
import { Client } from "pg";

import { createLogger } from "@/logger";

const log = createLogger("device-events");

export type DeviceEventType = "unpaired" | "context_changed" | "call";

/** What the database announces: whom it concerns, not what changed. */
export interface DeviceAnnouncement {
  type: DeviceEventType;
  account_id: string;
  client_id?: string;
  kid_id?: string;
}

export interface DeviceSubscriber {
  accountId: string;
  clientId: string;
  /** Read at every announcement, so it may change while connected. */
  kidIds: readonly string[];
  send(type: DeviceEventType): void;
}

export interface AnnouncementSource {
  /** Start listening; `onLost` = the connection dropped (call start again). */
  start(onAnnouncement: (payload: string) => void, onLost: () => void): Promise<void>;
}

export interface DeviceEventHub {
  /** Register a connected device; returns how to unregister it. */
  subscribe(subscriber: DeviceSubscriber): () => void;
}

const RETRY_MS = [1_000, 5_000, 15_000, 60_000];

export function createDeviceEventHub(
  source: AnnouncementSource,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
): DeviceEventHub {
  const subscribers = new Set<DeviceSubscriber>();
  let isListening = false;
  let hasListened = false;

  function dispatch(payload: string): void {
    let event: DeviceAnnouncement;
    try {
      event = JSON.parse(payload) as DeviceAnnouncement;
    } catch {
      return;
    }
    for (const subscriber of [...subscribers]) {
      if (subscriber.accountId !== event.account_id) continue;
      const isConcerned = event.client_id
        ? subscriber.clientId === event.client_id
        : event.kid_id !== undefined && subscriber.kidIds.includes(event.kid_id);
      if (isConcerned) subscriber.send(event.type);
    }
  }

  async function listen(): Promise<void> {
    if (isListening) return;
    isListening = true;
    for (let attempt = 0; ; attempt++) {
      try {
        await source.start(dispatch, () => {
          isListening = false;
          void listen();
        });
        if (attempt > 0 || hasListened) {
          for (const s of [...subscribers]) {
            s.send("context_changed");
            s.send("call");
          }
        }
        hasListened = true;
        return;
      } catch (error) {
        log.error("listen_failed", { attempt, error: String(error) });
        await wait(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
      }
    }
  }
  return {
    subscribe(subscriber) {
      subscribers.add(subscriber);
      void listen();
      return () => subscribers.delete(subscriber);
    },
  };
}

/** LISTEN on a connection of its own (a pooled one would be handed to someone else). */
const postgresSource: AnnouncementSource = {
  async start(onAnnouncement, onLost) {
    const client = new Client({ connectionString: process.env.DATABASE_URL_SERVICE, keepAlive: true });
    let isLost = false;
    const lose = (): void => {
      if (isLost) return;
      isLost = true;
      client.end().catch(() => {});
      onLost();
    };
    client.on("notification", (message) => onAnnouncement(message.payload ?? ""));
    await client.connect();
    client.on("error", lose);
    client.on("end", lose);
    await client.query("listen device_events");
  },
};

/** Next's dev server reloads modules; the hub (and its connection) must not multiply. */
const globalHub = globalThis as { __deviceEventHub?: DeviceEventHub };

export function deviceEventHub(): DeviceEventHub {
  globalHub.__deviceEventHub ??= createDeviceEventHub(postgresSource);
  return globalHub.__deviceEventHub;
}

/** How often an open connection gets a sign of life and its device is checked again. */
export const HEARTBEAT_MS = 30_000;
/** A connection ends after this long; the device opens a new one. */
export const MAX_CONNECTION_MS = 60 * 60_000;

/**
 * One device's event stream (server-sent events). It starts with `ready`, so
 * the device knows it won't miss anything from here on. `loadKidIds` (null =
 * the device was removed) is asked with every heartbeat, so a removed device is
 * cut off even if the announcement got lost, and after every change, because
 * the change may have been the kids it may reach.
 */
export function deviceEventStream(
  hub: DeviceEventHub,
  device: Omit<DeviceSubscriber, "send">,
  options: {
    signal: AbortSignal;
    loadKidIds: () => Promise<readonly string[] | null>;
    heartbeatMs?: number;
    maxConnectionMs?: number;
  },
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let stop = (): void => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let isOpen = true;
      const write = (text: string): void => {
        if (!isOpen) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const event = (type: string): void => write(`event: ${type}\ndata: {}\n\n`);
      const subscriber: DeviceSubscriber = {
        ...device,
        send: (type) => {
          event(type);
          if (type === "unpaired") stop();
          // A call changes nothing about the device itself.
          else if (type !== "call") checkDevice();
        },
      };
      const checkDevice = (): void => {
        options.loadKidIds().then(
          (kidIds) => {
            if (kidIds) {
              subscriber.kidIds = kidIds;
              return;
            }
            event("unpaired");
            stop();
          },
          () => {}, // the database is unreachable right now: ask again next time
        );
      };
      const unsubscribe = hub.subscribe(subscriber);
      const heartbeat = setInterval(() => {
        write(": still here\n\n");
        checkDevice();
      }, options.heartbeatMs ?? HEARTBEAT_MS);
      const end = setTimeout(() => stop(), options.maxConnectionMs ?? MAX_CONNECTION_MS);
      stop = () => {
        if (!isOpen) return;
        isOpen = false;
        clearInterval(heartbeat);
        clearTimeout(end);
        unsubscribe();
        options.signal.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {
          // The device closed it first.
        }
      };
      options.signal.addEventListener("abort", stop);
      write("retry: 5000\n");
      event("ready");
    },
    cancel() {
      stop();
    },
  });
}
