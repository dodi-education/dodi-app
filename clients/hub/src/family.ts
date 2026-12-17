/**
 * A paired dodi-bot's work for its family: open what a conversation needs, save
 * what was said, keep the memory up to date. Everything is opened and sealed
 * here; the platform and the screen program only get what they need.
 */
import {
  devicePrompts,
  renderDevicePrompt,
  type DevicePrompts,
  type DevicePromptValues,
} from "@dodi/ai/device-prompts";
import { isTodayBirthday } from "@dodi/ai/dodi-context";
import { createMemoryUpdater } from "@dodi/client-state/memory-update";
import type { ResolvedExecution } from "@dodi/client-state/resolve-execution";
import { createTranscriptSync } from "@dodi/client-state/transcript-sync";
import { deriveDeviceKeyPairsFromSeed, fromBase64Url, randomUuid, unwrapKeyWithDevice } from "@dodi/crypto";
import { verifyDelivery } from "@dodi/protocol/device-pairing";
import { UnknownVaultKeyError, VaultSession, type StoredDataKey } from "@dodi/vault";

import type { Connection } from "./connection";
import type { AiRefusal, DodiAiAccess } from "./dodi-ai";
import type { HubStore, StoredPairing } from "./store";

/** GET /api/authorized-clients/self/context (sealed). */
interface ContextAnswer {
  kid: {
    id: string;
    display_name: string;
    birthdate: string | null;
    language: string;
    parent_notes: string | null;
    memory: string | null;
    memory_version: number;
  };
  companion_name_enc: string | null;
  persona: { id: string; name: string; soul: string };
  models: {
    voice: { provider: string; model: string; voice: string | null };
    thinking: { provider: string; model: string };
  } | null;
  prompts: DevicePrompts | { version: string };
}

/** One kid's context, opened. */
interface OpenContext {
  kidId: string;
  personaId: string;
  values: DevicePromptValues;
  memoryVersion: number;
  models: ContextAnswer["models"];
  prompts: DevicePrompts;
}

export interface KidChoice {
  id: string;
  name: string;
}

export interface VoiceAccess {
  provider: "xai";
  url: string;
  token: string;
  model: string;
  voice: string;
}

/** What the screen program needs to start talking. */
export interface ConversationStart {
  kidId: string;
  instructions: string;
  /** Said on the kid's behalf, so dodi speaks first. */
  greeting: string;
  language: string;
  /** Null when dodi AI can't be used right now; `refusal` says why. */
  voice: VoiceAccess | null;
  refusal: AiRefusal | null;
}

const XAI_REALTIME_URL = "wss://api.x.ai/v1/realtime";
const DEFAULT_VOICE = "ara";

export interface Family {
  /** The kids a parent allows, the one from pairing first. */
  loadKids(): Promise<KidChoice[]>;
  startConversation(kidId: string): Promise<ConversationStart>;
  recordRound(round: { role: "kid" | "dodi"; text: string; occurredAt: string }): void;
  /** Save what is left, then bring the memory up to date (days that are over). */
  endConversation(): Promise<void>;
  /** Process finished days of these kids into their memory. */
  updateMemories(kidIds: readonly string[]): Promise<void>;
  /** Something changed on the platform: don't use what is in memory any more. */
  markChanged(): void;
}

/** The family's key out of what pairing stored; throws when it isn't the family's. */
export function openFamilyKey(pairing: StoredPairing): Uint8Array {
  const { deviceId, accountId, kidId, delivery } = pairing;
  const isFromFamily = verifyDelivery(
    fromBase64Url(pairing.familyProofKey),
    { deviceId, accountId, kidId, keyId: delivery.keyId, wrap: delivery.wrap },
    delivery.proof,
  );
  if (!isFromFamily) throw new Error("The stored key is not from this family");
  return unwrapKeyWithDevice(deriveDeviceKeyPairsFromSeed(fromBase64Url(pairing.seed)).kem.secretKey, delivery.wrap);
}

export function createFamily(deps: {
  connection: Pick<Connection, "client">;
  pairing: StoredPairing;
  store: Pick<HubStore, "outbox">;
  ai: DodiAiAccess;
  /** Is the live channel up, so that a kept context can be trusted? */
  isLive: () => boolean;
}): Family {
  const { ai } = deps;
  const api = deps.connection.client;
  const vault = new VaultSession(openFamilyKey(deps.pairing));
  const contexts = new Map<string, OpenContext>();
  let prompts: DevicePrompts = devicePrompts("robot");
  let hasKeys = false;
  let currentKidId: string | null = null;
  let lastGreetedDay = "";
  let memoryChain: Promise<void> = Promise.resolve();
  /** What the memory pass that is running works with (one at a time). */
  let memoryContext: OpenContext | null = null;
  /** Counts changes, so that an answer from before one is not kept. */
  let changes = 0;
  const markChanged = (): void => {
    changes += 1;
    contexts.clear();
  };

  async function json<T>(path: string): Promise<T> {
    const res = await api.request(path);
    if (!res.ok) throw new Error(`${path.split("?")[0]} failed (${res.status})`);
    return (await res.json()) as T;
  }

  async function loadKeys(): Promise<void> {
    const { keys } = await json<{ keys: StoredDataKey[] }>("/api/vault/data-keys");
    vault.loadDataKeys(keys);
    hasKeys = true;
  }

  /** Open sealed values; a key made a moment ago elsewhere is fetched first. */
  async function withKeys<T>(open: () => T): Promise<T> {
    if (!hasKeys) await loadKeys();
    try {
      return open();
    } catch (error) {
      if (!(error instanceof UnknownVaultKeyError)) throw error;
      await loadKeys();
      return open();
    }
  }

  async function loadContext(kidId: string, options: { isFresh?: boolean } = {}): Promise<OpenContext> {
    const kept = contexts.get(kidId);
    if (kept && !options.isFresh && deps.isLive()) return kept;
    const before = changes;
    const answer = await json<ContextAnswer>(
      `/api/authorized-clients/self/context?kid=${kidId}&prompts=${prompts.version}`,
    );
    if ("voice" in answer.prompts) prompts = answer.prompts;
    const { kid, persona } = answer;
    const context = await withKeys(
      (): OpenContext => ({
        kidId,
        personaId: persona.id,
        memoryVersion: kid.memory_version,
        models: answer.models,
        prompts,
        values: {
          personaSoul: vault.decryptField(persona.soul) ?? "",
          personaName: vault.decryptField(persona.name) ?? "",
          companionName: vault.decryptField(answer.companion_name_enc),
          childName: vault.decryptField(kid.display_name) ?? "",
          childBirthdate: vault.decryptField(kid.birthdate),
          childLanguage: kid.language,
          memory: vault.decryptField(kid.memory),
          parentNotes: vault.decryptField(kid.parent_notes),
        },
      }),
    );
    if (changes === before) contexts.set(kidId, context);
    return context;
  }

  // The kid's key was replaced while turns were waiting: fetch it, save again.
  api.onKeyOutdated?.(() => {
    void loadKeys()
      .then(() => (currentKidId ? transcripts.flushNow(currentKidId) : undefined))
      .catch(() => {});
  });

  const transcripts = createTranscriptSync({
    api,
    getSession: () => vault,
    getPersonaId: (kidId) => contexts.get(kidId)?.personaId ?? null,
    storage: deps.store.outbox,
    randomUUID: randomUuid,
  });

  async function resolveThinking(): Promise<ResolvedExecution | null> {
    const model = memoryContext?.models?.thinking;
    if (!model) return null;
    const key = await ai.thinkingKey();
    // Another provider's key would fail there: wait until both agree.
    if (!key.ok || key.value.provider !== model.provider) return null;
    return { provider: key.value.provider, model: model.model, apiKey: key.value.apiKey, isManaged: true };
  }

  const updateMemory = createMemoryUpdater({
    api,
    sources: {
      getSession: () => vault,
      loadKid: async (kidId) => {
        memoryContext = await loadContext(kidId, { isFresh: true });
        return {
          memory: memoryContext.values.memory,
          memory_version: memoryContext.memoryVersion,
          active_persona: { id: memoryContext.personaId },
        };
      },
      getActivePersona: async () => ({ soul: memoryContext?.values.personaSoul ?? "" }),
    },
    resolveThinking,
    invalidateKids: markChanged,
    reportUsage: () => {},
    randomUUID: randomUuid,
  });

  /** One kid after the other, never two passes at once. */
  function updateMemories(kidIds: readonly string[]): Promise<void> {
    memoryChain = memoryChain.then(async () => {
      for (const kidId of kidIds) await updateMemory(kidId).catch(() => false);
    });
    return memoryChain;
  }

  return {
    async loadKids() {
      const [self, rows] = await Promise.all([
        json<{ kid_ids: string[] }>("/api/authorized-clients/self"),
        json<Array<{ id: string; display_name: string }>>("/api/kids"),
      ]);
      return withKeys(() =>
        self.kid_ids.flatMap((id) => {
          const row = rows.find((r) => r.id === id);
          return row ? [{ id, name: vault.decryptField(row.display_name) ?? "" }] : [];
        }),
      );
    },

    async startConversation(kidId) {
      // Side by side: a kid is waiting.
      const [context, access] = await Promise.all([loadContext(kidId), ai.voiceToken()]);
      const { values, models } = context;
      const isUsable = access.ok && models?.voice.provider === access.value.provider;
      const voice: VoiceAccess | null = isUsable
        ? {
            provider: access.value.provider,
            url: XAI_REALTIME_URL,
            token: access.value.token,
            model: models!.voice.model,
            voice: models!.voice.voice ?? DEFAULT_VOICE,
          }
        : null;

      const today = new Date().toLocaleDateString("en-CA");
      const isFirstToday = lastGreetedDay !== `${kidId} ${today}`;
      lastGreetedDay = `${kidId} ${today}`;
      const { greetings } = context.prompts;

      currentKidId = kidId;
      transcripts.beginDay(kidId);
      void transcripts.syncAndSeed(kidId);
      return {
        kidId,
        instructions: renderDevicePrompt(context.prompts, context.prompts.voice, values),
        greeting: !isFirstToday
          ? greetings.short
          : isTodayBirthday(values.childBirthdate)
            ? greetings.birthday
            : greetings.long,
        language: values.childLanguage,
        voice,
        refusal: voice ? null : access.ok ? "not_available" : access.reason,
      };
    },

    recordRound: (round) => transcripts.recordRound(round),

    async endConversation() {
      const kidId = currentKidId;
      if (!kidId) return;
      await transcripts.flushNow(kidId);
      await updateMemories([kidId]);
    },

    updateMemories,
    markChanged,
  };
}
