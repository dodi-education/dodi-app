/**
 * The hub: paired or not, and what follows from it. The screen program talks to
 * it through `Hub` (over the local socket, see socket.ts).
 */
import { createConnection, DeviceUnpairedError, type Connection } from "./connection";
import { createDodiAiAccess } from "./dodi-ai";
import { createFamily, type ConversationStart, type Family, type KidChoice } from "./family";
import { openLiveChannel, type LiveChannel } from "./live-channel";
import { createPairingClient, PairingError, type PairingClientOptions, type PairingErrorCode } from "./pairing";
import type { HubStore, PendingPairing, StoredPairing } from "./store";

/** Shown to the screen program; holds no keys and nothing about a kid but the first name. */
export interface HubState {
  status: "unpaired" | "pairing" | "paired";
  /** Why the last attempt to pair failed. */
  error: PairingErrorCode | null;
  kids: KidChoice[];
  activeKidId: string | null;
}

export class HubError extends Error {
  constructor(readonly code: "not_paired" | "already_paired" | "unknown_kid" | "offline" | "bad_request") {
    super(code);
    this.name = "HubError";
  }
}

export interface HubOptions {
  apiUrl: string;
  aiUrl: string | null;
  store: HubStore;
  /** What the parent sees in the app's list of devices. */
  deviceName: string;
  log?: (message: string) => void;
  fetch?: typeof fetch;
  wait?: PairingClientOptions["wait"];
}

export interface Hub {
  getState(): HubState;
  subscribe(listener: (state: HubState) => void): () => void;
  /** Go on where the last run stopped. */
  start(): void;
  stop(): void;
  /** Redeem a typed code; the rest is told through the state. */
  pair(code: string): Promise<HubState>;
  /** Disconnect from the family and forget it. */
  unpair(): Promise<HubState>;
  selectKid(kidId: string): HubState;
  startConversation(): Promise<ConversationStart>;
  recordRound(round: { role: "kid" | "dodi"; text: string; occurredAt: string }): void;
  endConversation(): Promise<void>;
}

const DAY_CHECK_MS = 10 * 60_000;

export function createHub(options: HubOptions): Hub {
  const { apiUrl, aiUrl, store } = options;
  const log = options.log ?? (() => {});
  const pairingClient = createPairingClient({ apiUrl, fetch: options.fetch, wait: options.wait });
  const listeners = new Set<(state: HubState) => void>();
  let state: HubState = { status: "unpaired", error: null, kids: [], activeKidId: null };
  let connection: Connection | null = null;
  let family: Family | null = null;
  let channel: LiveChannel | null = null;
  let dayTimer: ReturnType<typeof setInterval> | null = null;
  let isLive = false;

  function setState(change: Partial<HubState>): void {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener(state);
  }

  function disconnect(): void {
    channel?.stop();
    if (dayTimer) clearInterval(dayTimer);
    channel = dayTimer = connection = family = null;
    isLive = false;
  }

  /** A parent removed this device: nothing of the family stays here. */
  function forget(): void {
    if (state.status === "unpaired" && !connection) return;
    disconnect();
    store.erase();
    log("unpaired: everything about the family was erased");
    setState({ status: "unpaired", error: null, kids: [], activeKidId: null });
  }

  function chosenKid(kids: readonly KidChoice[]): string | null {
    const wanted = store.read().activeKidId;
    return kids.some((k) => k.id === wanted) ? wanted! : (kids[0]?.id ?? null);
  }

  async function refreshKids(): Promise<void> {
    const current = family;
    if (!current) return;
    try {
      const kids = await current.loadKids();
      if (family === current) setState({ kids, activeKidId: chosenKid(kids) });
    } catch (error) {
      if (!(error instanceof DeviceUnpairedError)) log(`loading the kids failed: ${String(error)}`);
    }
  }

  function connect(pairing: StoredPairing): void {
    const mine = createConnection({
      apiUrl,
      identity: pairing,
      fetch: options.fetch,
      // A late answer to an old pairing must not erase a new one.
      onUnpaired: () => {
        if (connection === mine) forget();
      },
    });
    connection = mine;
    const ai = createDodiAiAccess({ aiUrl, getToken: mine.getToken, fetch: options.fetch });
    family = createFamily({ connection: mine, pairing, store, ai, isLive: () => isLive });
    setState({ status: "paired", error: null, kids: [], activeKidId: store.read().activeKidId ?? pairing.kidId });

    let isFirst = true;
    channel = openLiveChannel(mine.client, (event) => {
      isLive = event !== "lost";
      if (event === "unpaired") {
        // Only the platform's own answer counts.
        void mine.confirmPaired().catch(() => {});
        return;
      }
      family?.markChanged();
      if (event === "lost") return;
      void refreshKids().then(() => {
        if (isFirst) updateMemories();
        isFirst = false;
      });
    });

    // Yesterday goes into the memory soon after midnight, before anyone is up.
    let day = new Date().toDateString();
    dayTimer = setInterval(() => {
      const today = new Date().toDateString();
      if (today === day) return;
      day = today;
      updateMemories();
    }, DAY_CHECK_MS);
    dayTimer.unref();
  }

  function updateMemories(): void {
    void family?.updateMemories(state.kids.map((k) => k.id));
  }

  async function finishPairing(pending: PendingPairing): Promise<void> {
    try {
      const pairing = await pairingClient.finish(pending);
      store.update({ pairing, pending: undefined, activeKidId: pairing.kidId });
      log("paired");
      connect(pairing);
    } catch (error) {
      const code = error instanceof PairingError ? error.code : "failed";
      store.update({ pending: undefined });
      log(`pairing ended: ${code}`);
      setState({ status: "unpaired", error: code });
    }
  }

  function needFamily(): Family {
    if (!family) throw new HubError("not_paired");
    return family;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    start() {
      const { pairing, pending } = store.read();
      if (pairing) {
        try {
          connect(pairing);
        } catch (error) {
          // Damaged, not removed: keep it and say so instead of erasing.
          log(`the stored pairing can't be used: ${String(error)}`);
        }
      } else if (pending) {
        setState({ status: "pairing", error: null });
        void finishPairing(pending);
      }
    },

    stop: disconnect,

    async pair(code) {
      if (state.status !== "unpaired") throw new HubError("already_paired");
      setState({ status: "pairing", error: null });
      try {
        const pending = await pairingClient.redeem(code, options.deviceName);
        store.update({ pending });
        void finishPairing(pending);
      } catch (error) {
        setState({ status: "unpaired", error: error instanceof PairingError ? error.code : "failed" });
      }
      return state;
    },

    async unpair() {
      if (!connection) throw new HubError("not_paired");
      try {
        const res = await connection.client.request("/api/authorized-clients/self", { method: "DELETE" });
        // Still listed in the parent's app otherwise, as a device that has the key.
        if (!res.ok) throw new HubError("offline");
      } catch (error) {
        if (!(error instanceof DeviceUnpairedError)) throw new HubError("offline");
      }
      forget();
      return state;
    },

    selectKid(kidId) {
      needFamily();
      if (!state.kids.some((k) => k.id === kidId)) throw new HubError("unknown_kid");
      store.update({ activeKidId: kidId });
      setState({ activeKidId: kidId });
      return state;
    },

    async startConversation() {
      const current = needFamily();
      if (!state.activeKidId) throw new HubError("unknown_kid");
      try {
        return await current.startConversation(state.activeKidId);
      } catch (error) {
        if (error instanceof DeviceUnpairedError) throw new HubError("not_paired");
        log(`starting a conversation failed: ${String(error)}`);
        throw new HubError("offline");
      }
    },

    recordRound: (round) => needFamily().recordRound(round),
    endConversation: async () => family?.endConversation(),
  };
}
