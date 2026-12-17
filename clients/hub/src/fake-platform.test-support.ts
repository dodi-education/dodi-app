/**
 * The platform, dodi AI and a parent's app, as far as a dodi-bot can tell:
 * enough to play a pairing, a conversation and a removal without a server. The
 * parent's half uses the same functions the app uses.
 */
import { devicePrompts } from "@dodi/ai/device-prompts";
import { generateVaultMasterKey, randomUuid, toBase64Url, wrapKeyForDevice, fromBase64Url } from "@dodi/crypto";
import {
  createPairingSecret,
  derivePairingKeys,
  formatRobotCode,
  proveDelivery,
  verifyDevice,
  type PairingSecret,
} from "@dodi/protocol/device-pairing";
import { VaultSession, type StoredDataKey, type TranscriptMirrorEntry } from "@dodi/vault";

const reply = (status: number, body: unknown): Response => Response.json(body, { status });

export class FakePlatform {
  readonly accountId = randomUuid();
  readonly vmk = generateVaultMasterKey();
  readonly vault = new VaultSession(this.vmk);
  readonly kids = [
    { id: randomUuid(), name: "Mia" },
    { id: randomUuid(), name: "Ben" },
  ];
  kidIds = [this.kids[0].id];
  keys: StoredDataKey[] = [];
  requests: string[] = [];
  isOnline = true;
  isRemoved = false;
  balance = true;
  memory = "Loves mangos";
  memoryVersion = 1;
  personaSoul = "Be a pirate.";
  birthdate: string | null = null;
  days: Array<{ id: string; local_date: string; version: number; content_enc: string; status: string }> = [];
  syncs: Array<Record<string, unknown>> = [];
  /** Answer the app gives to a device: a wrong one plays a lying platform. */
  tamper: ((delivery: { key_id: string; wrap: unknown; proof: string }) => void) | null = null;
  #setup: { secret: PairingSecret; device: Record<string, string> | null; answer: Record<string, unknown> | null } | null =
    null;
  #streams = new Set<ReadableStreamDefaultController<Uint8Array>>();

  constructor() {
    for (const kid of this.kids) this.addKey(kid.id);
  }

  addKey(kidId: string): void {
    const { row } = this.vault.createDataKey("kid", kidId);
    this.keys = [...this.keys.map((k) => (k.subject_id === kidId ? { ...k, is_current: false } : k)), row];
    this.vault.loadDataKeys(this.keys);
  }

  /** The parent's app shows a code. */
  createCode(): string {
    this.#setup = { secret: createPairingSecret("robot"), device: null, answer: null };
    return formatRobotCode(this.#setup.secret);
  }

  /** The parent's app checks the device that showed up, and answers. */
  async answerDevice(): Promise<"connected" | "cancelled" | "nobody"> {
    const setup = this.#setup;
    if (!setup?.device) return "nobody";
    const d = setup.device;
    const keys = await derivePairingKeys(setup.secret);
    const identity = {
      deviceId: d.device_id,
      kemPublicKey: d.kem_public_key,
      signPublicKey: d.sign_public_key,
      kemKeySignature: d.kem_key_signature,
    };
    if (!verifyDevice(keys, setup.secret, identity, d.proof)) {
      setup.answer = { status: "cancelled" };
      return "cancelled";
    }
    const wrap = wrapKeyForDevice(fromBase64Url(d.kem_public_key), this.vmk);
    const delivery = { deviceId: d.device_id, accountId: this.accountId, kidId: this.kids[0].id, keyId: "k1", wrap };
    const answer = { key_id: "k1", wrap, proof: proveDelivery(keys.family, delivery) };
    this.tamper?.(answer);
    setup.answer = { status: "completed", account_id: this.accountId, kid_id: this.kids[0].id, delivery: answer };
    return "connected";
  }

  announce(event: string): void {
    for (const stream of this.#streams) stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: {}\n\n`));
  }

  hangUp(): void {
    for (const stream of this.#streams) stream.close();
    this.#streams.clear();
  }

  openDay(date: string): TranscriptMirrorEntry[] {
    const day = this.days.find((d) => d.local_date === date);
    return day ? this.vault.decryptJson<{ entries: TranscriptMirrorEntry[] }>(day.content_enc)!.entries : [];
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = `${method} ${url.pathname.replace(/[0-9a-f-]{36}/, "<kid>")}`;
    this.requests.push(path);
    if (!this.isOnline) throw new TypeError("fetch failed");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, never>) : {};
    const unpaired = reply(401, { error: "This device was removed", code: "DEVICE_UNPAIRED" });
    const setup = this.#setup;

    switch (path) {
      case "POST /api/device-setups/redeem":
        if (!setup || setup.secret.lookupId !== body.lookup_id) return reply(404, { code: "NOT_FOUND" });
        if (setup.device) return reply(409, { code: "CODE_USED" });
        setup.device = body;
        return reply(200, { status: "waiting" });
      case "POST /api/device-setups/status":
        return reply(200, setup?.answer ?? { status: "waiting" });
      case "POST /api/authorized-clients/challenge":
        return this.isRemoved ? unpaired : reply(200, { nonce: "nonce" });
      case "POST /api/authorized-clients/token":
        return reply(200, { token: `t-${toBase64Url(new Uint8Array([this.requests.length & 255]))}` });
    }
    if (this.isRemoved) return unpaired;

    const kidId = url.pathname.match(/kids\/([^/]+)/)?.[1] ?? url.searchParams.get("kid") ?? "";
    const seal = (text: string) => this.vault.forKid(kidId).encryptField(text);
    switch (path) {
      case "GET /api/authorized-clients/self":
        return reply(200, { kind: "robot", kid_ids: this.kidIds });
      case "DELETE /api/authorized-clients/self":
        this.isRemoved = true;
        return reply(200, { ok: true });
      case "GET /api/authorized-clients/self/events": {
        let mine: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            mine = controller;
            this.#streams.add(controller);
            controller.enqueue(new TextEncoder().encode("retry: 5000\nevent: ready\ndata: {}\n\n"));
          },
          cancel: () => void this.#streams.delete(mine),
        });
        init?.signal?.addEventListener("abort", () => {
          if (this.#streams.delete(mine)) mine.error(new Error("aborted"));
        });
        return new Response(stream);
      }
      case "GET /api/authorized-clients/self/context": {
        const prompts = devicePrompts("robot");
        return reply(200, {
          kid: {
            id: kidId,
            display_name: seal(this.kids.find((k) => k.id === kidId)!.name),
            birthdate: this.birthdate && seal(this.birthdate),
            language: "de",
            parent_notes: null,
            memory: seal(this.memory),
            memory_version: this.memoryVersion,
          },
          companion_name_enc: null,
          persona: { id: randomUuid(), name: "Dodi", soul: this.personaSoul },
          models: {
            voice: { provider: "xai", model: "grok-voice", voice: "eve" },
            thinking: { provider: "venice", model: "thinker" },
          },
          prompts: url.searchParams.get("prompts") === prompts.version ? { version: prompts.version } : prompts,
        });
      }
      case "GET /api/vault/data-keys":
        return reply(200, { keys: this.keys.filter((k) => this.kidIds.includes(k.subject_id)), is_enabled: true });
      case "GET /api/kids":
        return reply(
          200,
          this.kids
            .filter((k) => this.kidIds.includes(k.id))
            .map((k) => ({ id: k.id, display_name: this.vault.forKid(k.id).encryptField(k.name) })),
        );
      case "GET /api/kids/<kid>/transcripts": {
        const date = url.searchParams.get("date");
        return reply(200, date ? (this.days.find((d) => d.local_date === date) ?? null) : this.days.filter((d) => d.status === "open"));
      }
      case "POST /api/kids/<kid>/transcripts": {
        const b = body as unknown as { localDate: string; contentEnc: string; expectedVersion: number };
        const current = this.keys.find((k) => k.subject_id === kidId && k.is_current)!;
        if (b.contentEnc.split(":")[2] !== current.id) return reply(409, { code: "KEY_OUTDATED" });
        const known = this.days.find((d) => d.local_date === b.localDate);
        if ((known?.version ?? 0) !== b.expectedVersion) {
          return reply(409, { code: "VERSION_CONFLICT", transcript: known });
        }
        const day = {
          id: known?.id ?? randomUuid(),
          local_date: b.localDate,
          version: b.expectedVersion + 1,
          content_enc: b.contentEnc,
          status: "open",
        };
        this.days = [...this.days.filter((d) => d !== known), day];
        return reply(201, { transcript: day, insertedCount: 1 });
      }
      case "GET /api/kids/<kid>/memories":
        return reply(200, []);
      case "POST /api/kids/<kid>/memory-sync":
        this.syncs.push(body);
        this.days = this.days.map((d) => ({ ...d, status: "processed" }));
        return reply(200, { memoryVersion: this.memoryVersion + 1, processedTranscriptIds: [] });
      case "POST /api/device/voice-token":
        return this.balance
          ? reply(200, { provider: "xai", token: "eph-1", expiresAt: "2026-12-17T12:05:00.000Z" })
          : reply(402, { error: "insufficient_balance" });
      case "POST /api/device/thinking-key":
        return reply(200, { provider: "venice", apiKey: "vk-short", expiresAt: "2026-12-17T12:10:00.000Z" });
    }
    return reply(404, { error: `no route ${path}` });
  };
}
