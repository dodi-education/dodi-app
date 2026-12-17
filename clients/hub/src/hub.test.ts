import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { connect as connectSocket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toBase64Url } from "@dodi/crypto";

import { FakePlatform } from "./fake-platform.test-support";
import { createHub, type Hub } from "./hub";
import { serveHub } from "./socket";
import { createHubStore } from "./store";

const thinking = vi.hoisted(() => ({ generateJson: vi.fn(), generateText: vi.fn(), made: [] as unknown[][] }));
vi.mock("@dodi/ai/client-thinking", () => ({
  createClientThinkingProvider: (...args: unknown[]) => {
    thinking.made.push(args);
    return thinking;
  },
}));

let dir: string;
let platform: FakePlatform;
let hub: Hub;
let logs: string[];
const open: Hub[] = [];

function newHub(): Hub {
  const made = createHub({
    apiUrl: "https://platform.test",
    aiUrl: "https://ai.test",
    store: createHubStore(dir),
    deviceName: "dodi-bot",
    fetch: platform.fetch,
    wait: () => new Promise((resolve) => setTimeout(resolve, 5)),
    log: (m) => logs.push(m),
  });
  open.push(made);
  return made;
}

const until = (check: () => boolean): Promise<void> => vi.waitFor(() => expect(check()).toBe(true), { timeout: 3000 });
const onDisk = (): string => readdirSync(dir).map((f) => readFileSync(path.join(dir, f), "utf8")).join("\n");
const today = (): string => new Date().toLocaleDateString("en-CA");

async function pair(): Promise<void> {
  await hub.pair(platform.createCode());
  expect(await platform.answerDevice()).toBe("connected");
  await until(() => hub.getState().kids.length > 0);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "dodi-hub-"));
  platform = new FakePlatform();
  logs = [];
  thinking.made.length = 0;
  thinking.generateJson.mockReset().mockResolvedValue({ creates: [], reinforces: [], discards: [], dossier: "New" });
  hub = newHub();
});

afterEach(() => {
  for (const made of open.splice(0)) made.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("pairing", () => {
  it("redeems the typed code, waits for the app and knows the kid", async () => {
    const typed = platform.createCode().toLowerCase().replaceAll("-", " ");
    expect((await hub.pair(typed)).status).toBe("pairing");
    await platform.answerDevice();
    await until(() => hub.getState().kids.length > 0);
    expect(hub.getState()).toEqual({
      status: "paired",
      error: null,
      kids: [{ id: platform.kids[0].id, name: "Mia" }],
      activeKidId: platform.kids[0].id,
    });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, "hub.json")).mode & 0o777).toBe(0o600);
    // The family's key only as a wrap, next to the seed that opens it.
    expect(onDisk()).not.toContain(toBase64Url(platform.vmk));
  });

  it("goes on after a restart, before and after the app answered", async () => {
    await hub.pair(platform.createCode());
    hub.stop();
    hub = newHub();
    hub.start();
    expect(hub.getState().status).toBe("pairing");
    await platform.answerDevice();
    await until(() => hub.getState().status === "paired");
    hub.stop();
    hub = newHub();
    hub.start();
    await until(() => hub.getState().kids.length === 1);
  });

  it("says what is wrong with a code", async () => {
    expect((await hub.pair("KPHX-4821")).error).toBe("invalid_code");
    expect((await hub.pair("KPHX-4821-ABCD")).error).toBe("unknown_code");
    // Right first group, typing mistake in the rest: the app refuses the proof.
    const code = platform.createCode();
    const last = code.at(-1) === "A" ? "B" : "A";
    await hub.pair(code.slice(0, -1) + last);
    expect(await platform.answerDevice()).toBe("cancelled");
    await until(() => hub.getState().error === "cancelled");
    platform.isOnline = false;
    expect((await hub.pair("KPHX-4821-ABCD")).error).toBe("offline");
    expect(hub.getState().status).toBe("unpaired");
  });

  it("takes no key the family did not vouch for", async () => {
    platform.tamper = (delivery) => {
      delivery.proof = delivery.proof.startsWith("A") ? `B${delivery.proof.slice(1)}` : `A${delivery.proof.slice(1)}`;
    };
    await hub.pair(platform.createCode());
    await platform.answerDevice();
    await until(() => hub.getState().error === "not_trusted");
    expect(onDisk()).not.toContain("delivery");
  });
});

describe("a conversation", () => {
  it("starts with everything the screen program needs, and dodi greets", async () => {
    await pair();
    const start = await hub.startConversation();
    expect(start.instructions).toContain("Be a pirate.");
    expect(start.instructions).toContain("Loves mangos");
    expect(start.instructions).toContain("Mia");
    expect(start.voice).toEqual({
      provider: "xai",
      url: "wss://api.x.ai/v1/realtime",
      token: "eph-1",
      model: "grok-voice",
      voice: "eve",
    });
    expect(start.greeting).toContain("Greet me");
    expect((await hub.startConversation()).greeting).toContain("single quick");
  });

  it("wishes a happy birthday, once", async () => {
    platform.birthdate = `2019-${today().slice(5)}`;
    await pair();
    expect((await hub.startConversation()).greeting).toContain("birthday");
    expect((await hub.startConversation()).greeting).not.toContain("birthday");
  });

  it("still hands over the instructions when dodi AI refuses, with the reason", async () => {
    await pair();
    platform.balance = false;
    expect(await hub.startConversation()).toMatchObject({ voice: null, refusal: "insufficient_balance" });
  });

  it("saves the turns sealed, and adds to a day another device began", async () => {
    await pair();
    const kid = platform.vault.forKid(platform.kids[0].id);
    const first = { id: "11111111-1111-4111-8111-111111111111", role: "kid", text: "Hi", occurred_at: "2026-01-01T06:00:00.000Z" };
    platform.days.push({
      id: "d",
      local_date: today(),
      version: 4,
      status: "open",
      content_enc: kid.encryptJson({ v: 1, entries: [first] }),
    });
    await hub.startConversation();
    hub.recordRound({ role: "dodi", text: "Ahoi Mia", occurredAt: new Date().toISOString() });
    await hub.endConversation();
    expect(platform.openDay(today()).map((e) => e.text)).toEqual(["Hi", "Ahoi Mia"]);
    expect(onDisk()).not.toContain("Ahoi");
  });

  it("keeps turns while offline and saves them after a restart", async () => {
    await pair();
    await hub.startConversation();
    platform.isOnline = false;
    hub.recordRound({ role: "kid", text: "Bist du da?", occurredAt: new Date().toISOString() });
    await hub.endConversation();
    hub.stop();
    platform.isOnline = true;
    hub = newHub();
    hub.start();
    await until(() => hub.getState().kids.length > 0);
    await hub.startConversation();
    await until(() => platform.openDay(today()).length === 1);
  });

  it("goes on under the kid's new key when a parent replaced it", async () => {
    await pair();
    await hub.startConversation();
    platform.addKey(platform.kids[0].id);
    hub.recordRound({ role: "kid", text: "Noch da", occurredAt: new Date().toISOString() });
    await until(() => platform.openDay(today()).length === 1);
  });

  it("uses a parent's change at once", async () => {
    await pair();
    await hub.startConversation();
    const before = platform.requests.filter((r) => r.endsWith("/context")).length;
    await hub.startConversation();
    expect(platform.requests.filter((r) => r.endsWith("/context")).length).toBe(before);
    platform.memory = "Loves dinosaurs";
    platform.announce("context_changed");
    await vi.waitFor(async () => expect((await hub.startConversation()).instructions).toContain("Loves dinosaurs"));
  });

  it("says so when there is no network", async () => {
    await pair();
    platform.announce("context_changed");
    platform.isOnline = false;
    await vi.waitFor(() => expect(hub.startConversation()).rejects.toThrow("offline"));
  });
});

describe("memory", () => {
  it("works finished days into the memory with a short-lived key, and leaves today open", async () => {
    await pair();
    const kid = platform.vault.forKid(platform.kids[0].id);
    const turn = { id: "22222222-2222-4222-8222-222222222222", role: "kid", text: "I like trains", occurred_at: "2026-01-01T06:00:00.000Z" };
    platform.days.push({
      id: "33333333-3333-4333-8333-333333333333",
      local_date: "2026-01-01",
      version: 2,
      status: "open",
      content_enc: kid.encryptJson({ v: 1, entries: [turn] }),
    });
    await hub.startConversation();
    await hub.endConversation();
    expect(thinking.made.map((a) => a.slice(0, 3))).toEqual([["venice", "vk-short", "thinker"]]);
    expect(String(thinking.generateJson.mock.calls[0][0])).toContain("Be a pirate.");
    expect(String(thinking.generateJson.mock.calls[0][1])).toContain("I like trains");
    const [sync] = platform.syncs;
    expect(sync).toMatchObject({ expectedMemoryVersion: 1, processedTranscripts: [{ version: 2 }] });
    expect(platform.vault.decryptField(sync.memoryDossierEnc as string)).toBe("New");
  });
});

describe("several kids", () => {
  it("offers those a parent allows, and talks to the chosen one", async () => {
    await pair();
    const [mia, ben] = platform.kids;
    expect(() => hub.selectKid(ben.id)).toThrow("unknown_kid");
    platform.kidIds = [mia.id, ben.id];
    platform.announce("context_changed");
    await until(() => hub.getState().kids.length === 2);
    expect(hub.selectKid(ben.id).activeKidId).toBe(ben.id);
    expect((await hub.startConversation()).instructions).toContain("Ben");
    // No longer allowed: back to the first one.
    platform.kidIds = [mia.id];
    platform.announce("context_changed");
    await until(() => hub.getState().activeKidId === mia.id);
  });
});

describe("being removed", () => {
  const erased = (): void => {
    expect(hub.getState()).toEqual({ status: "unpaired", error: null, kids: [], activeKidId: null });
    expect(readdirSync(dir)).toEqual([]);
  };

  it("forgets the family when the live channel says so and the platform confirms it", async () => {
    await pair();
    platform.isRemoved = true;
    platform.announce("unpaired");
    await until(() => hub.getState().status === "unpaired");
    erased();
  });

  it("does not believe the channel alone", async () => {
    await pair();
    platform.announce("unpaired");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hub.getState().status).toBe("paired");
  });

  it("notices after being switched off for a while", async () => {
    await pair();
    hub.stop();
    platform.isRemoved = true;
    hub = newHub();
    hub.start();
    await until(() => hub.getState().status === "unpaired");
    erased();
  });

  it("never forgets the family because of anything else", async () => {
    await pair();
    hub.stop();
    const real = platform.fetch;
    const answers = [
      () => Response.json({ error: "Unauthorized" }, { status: 401 }),
      () => Response.json({ error: "Unknown or inactive client" }, { status: 404 }),
      () => new Response("<html>", { status: 502 }),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const answer of answers) {
      Object.assign(platform, { fetch: async () => answer() });
      hub = newHub();
      hub.start();
      await hub.startConversation().catch(() => {});
      expect(hub.getState().status).toBe("paired");
      expect(existsSync(path.join(dir, "hub.json"))).toBe(true);
      hub.stop();
    }
    Object.assign(platform, { fetch: real });
  });

  it("disconnects itself, but only when the platform heard it", async () => {
    await pair();
    platform.isOnline = false;
    await expect(hub.unpair()).rejects.toThrow("offline");
    expect(hub.getState().status).toBe("paired");
    platform.isOnline = true;
    await hub.unpair();
    erased();
    // And can be added again.
    platform.isRemoved = false;
    await pair();
  });

  it("logs nothing about the family", async () => {
    await pair();
    await hub.startConversation();
    await hub.unpair();
    const text = logs.join("\n");
    for (const secret of ["Mia", "mangos", platform.accountId, "eph-1"]) expect(text).not.toContain(secret);
  });
});

describe("the socket", () => {
  it("answers requests, tells changes, and is private", async () => {
    const socketPath = path.join(dir, "run", "hub.sock");
    const server = await serveHub(hub, socketPath);
    try {
      expect(statSync(socketPath).mode & 0o777).toBe(0o600);
      const socket = connectSocket(socketPath);
      const got: Array<Record<string, unknown>> = [];
      let rest = "";
      socket.on("data", (d) => {
        const lines = (rest + String(d)).split("\n");
        rest = lines.pop()!;
        got.push(...lines.map((l) => JSON.parse(l) as Record<string, unknown>));
      });
      await until(() => got.length === 1);
      expect(got[0]).toMatchObject({ event: "state", state: { status: "unpaired" } });
      socket.write('{"id":1,"method":"conversation_start"}\n{"id":2,"method":"nope"}\nnot json\n');
      socket.write(`{"id":3,"method":"pair","params":{"code":"${platform.createCode()}"}}\n`);
      await until(() => got.some((m) => m.id === 3));
      expect(got).toContainEqual({ id: 1, error: "not_paired" });
      expect(got).toContainEqual({ id: 2, error: "bad_request" });
      expect(got).toContainEqual({ id: null, error: "bad_request" });
      await platform.answerDevice();
      await until(() => got.some((m) => (m.state as { status?: string } | undefined)?.status === "paired"));
      socket.destroy();
    } finally {
      server.close();
    }
  });
});
