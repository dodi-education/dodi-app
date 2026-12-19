import { describe, expect, it, vi } from "vitest";

import {
  createDeviceEventHub,
  deviceEventStream,
  type AnnouncementSource,
  type DeviceEventHub,
  type DeviceSubscriber,
} from "./device-events";

function fakeSource(failures = 0) {
  let left = failures;
  const state = { starts: 0, announce: (_: object) => {}, drop: () => {} };
  const source: AnnouncementSource = {
    start: async (onAnnouncement, onLost) => {
      state.starts += 1;
      if (left-- > 0) throw new Error("no database");
      state.announce = (event) => onAnnouncement(JSON.stringify(event));
      state.drop = onLost;
    },
  };
  return { source, state };
}

const device = (over: Partial<DeviceSubscriber> = {}) => {
  const got: string[] = [];
  return { got, subscriber: { accountId: "a", clientId: "c1", kidIds: ["mia"], send: (t: string) => void got.push(t), ...over } };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("device event hub", () => {
  it("tells exactly the devices it concerns", async () => {
    const { source, state } = fakeSource();
    const hub = createDeviceEventHub(source);
    const mia = device();
    const ben = device({ clientId: "c2", kidIds: ["ben"] });
    const stranger = device({ accountId: "b", clientId: "c1" });
    for (const { subscriber } of [mia, ben, stranger]) hub.subscribe(subscriber);
    await settle();
    expect(state.starts).toBe(1);
    state.announce({ type: "context_changed", account_id: "a", kid_id: "mia" });
    state.announce({ type: "unpaired", account_id: "a", client_id: "c2" });
    state.announce({ type: "context_changed", account_id: "a" }); // about nobody
    expect([mia.got, ben.got, stranger.got]).toEqual([["context_changed"], ["unpaired"], []]);
  });

  it("listens again after a lost connection and has everyone look again", async () => {
    const { source, state } = fakeSource();
    const hub = createDeviceEventHub(source, async () => {});
    const mia = device();
    hub.subscribe(mia.subscriber);
    await settle();
    expect(mia.got).toEqual([]);
    state.drop();
    await settle();
    expect(state.starts).toBe(2);
    // A call may have started or ended meanwhile, too.
    expect(mia.got).toEqual(["context_changed", "call"]);
  });

  it("rings only the device a call is for", async () => {
    const { source, state } = fakeSource();
    const hub = createDeviceEventHub(source);
    const called = device();
    const sibling = device({ clientId: "c2" });
    const stranger = device({ accountId: "b", clientId: "c1" });
    for (const { subscriber } of [called, sibling, stranger]) hub.subscribe(subscriber);
    await settle();
    state.announce({ type: "call", account_id: "a", client_id: "c1" });
    expect([called.got, sibling.got, stranger.got]).toEqual([["call"], [], []]);
  });

  it("keeps trying while the database is away", async () => {
    const { source, state } = fakeSource(3);
    const waits: number[] = [];
    const hub = createDeviceEventHub(source, async (ms) => void waits.push(ms));
    const mia = device();
    const unsubscribe = hub.subscribe(mia.subscriber);
    await settle();
    expect(state.starts).toBe(4);
    expect(waits).toEqual([1000, 5000, 15000]);
    unsubscribe();
    state.announce({ type: "context_changed", account_id: "a", kid_id: "mia" });
    expect(mia.got).toEqual(["context_changed", "call"]); // only the ones after connecting
  });
});

describe("a device's stream", () => {
  function open(options: Partial<Parameters<typeof deviceEventStream>[2]> = {}) {
    let subscriber: DeviceSubscriber | null = null;
    const unsubscribe = vi.fn();
    const hub: DeviceEventHub = {
      subscribe: (s) => {
        subscriber = s;
        return unsubscribe;
      },
    };
    const abort = new AbortController();
    const stream = deviceEventStream(
      hub,
      { accountId: "a", clientId: "c1", kidIds: ["mia"] },
      { signal: abort.signal, loadKidIds: async () => ["mia"], ...options },
    );
    return {
      text: new Response(stream).text(),
      send: (t: "unpaired" | "context_changed" | "call") => subscriber!.send(t),
      kidIds: () => subscriber!.kidIds,
      unsubscribe,
      abort,
    };
  }

  it("says it is ready, passes events on, and ends when the device is removed", async () => {
    const s = open();
    s.send("context_changed");
    s.send("unpaired");
    s.send("context_changed"); // too late
    expect(await s.text).toBe(
      "retry: 5000\nevent: ready\ndata: {}\n\nevent: context_changed\ndata: {}\n\nevent: unpaired\ndata: {}\n\n",
    );
    expect(s.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("cuts a removed device off even when the announcement got lost", async () => {
    const s = open({ heartbeatMs: 5, loadKidIds: async () => null });
    expect(await s.text).toContain("event: unpaired");
  });

  it("does not take an unreachable database for a removal", async () => {
    const loadKidIds = vi.fn(async () => {
      throw new Error("no database");
    });
    const s = open({ heartbeatMs: 5, maxConnectionMs: 40, loadKidIds });
    const text = await s.text;
    expect(loadKidIds).toHaveBeenCalled();
    expect(text).toContain(": still here");
    expect(text).not.toContain("unpaired");
  });

  it("hears about a kid the parent allows while it is connected", async () => {
    const s = open({ loadKidIds: async () => ["mia", "ben"] });
    s.send("context_changed");
    await settle();
    expect(s.kidIds()).toEqual(["mia", "ben"]);
    s.abort.abort();
    await s.text;
  });

  it("passes a call on without looking the device up again", async () => {
    const loadKidIds = vi.fn(async () => ["mia"]);
    const s = open({ loadKidIds });
    s.send("call");
    await settle();
    expect(loadKidIds).not.toHaveBeenCalled();
    s.abort.abort();
    expect(await s.text).toBe("retry: 5000\nevent: ready\ndata: {}\n\nevent: call\ndata: {}\n\n");
  });

  it("stops when the device hangs up", async () => {
    const s = open();
    s.abort.abort();
    await s.text;
    expect(s.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
