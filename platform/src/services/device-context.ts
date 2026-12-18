/**
 * Everything a dodi device needs for a conversation, in one answer: a small
 * device should not have to make six requests before it can say hello. All
 * personal fields are ciphertext under the kid's or persona's key.
 */
import { devicePrompts, type DevicePrompts } from "@dodi/ai/device-prompts";
import type { Json } from "@dodi/types/database";

import type { Db } from "@/lib/db";

import { getDodiAIDefaults } from "./dodi-ai";
import { getKid } from "./kids";
import { getTranscriptByDay } from "./memory";
import { getGlobalDefaultPersona, getPersona } from "./personas";

export interface DeviceContext {
  account_id: string;
  kid: {
    id: string;
    display_name: string;
    birthdate: string | null;
    language: string;
    parent_notes: string | null;
    memory: string | null;
    memory_version: number;
    date_preferences: Json | null;
  };
  /** The active companion's own name (sealed), null = none. */
  companion_name_enc: string | null;
  /** The active companion's personality; the built-in one is plaintext. */
  persona: { id: string; name: string; soul: string };
  /** That persona's key under the kid's, when it has one. */
  persona_grant: { key_id: string; key_enc: string } | null;
  /** The requested day's conversation so far; null = nothing yet. */
  day: { local_date: string; version: number; content_enc: string | null } | null;
  /** The dodi AI models to use. Null: dodi AI is not set up here. */
  models: {
    voice: { provider: string; model: string; voice: string | null };
    thinking: { provider: string; model: string };
  } | null;
  /** Left out when the device already has this version. */
  prompts: DevicePrompts | { version: string };
}

export async function getDeviceContext(
  db: Db,
  serviceDb: Db,
  input: {
    accountId: string;
    kidId: string;
    kind: "globe" | "explorer";
    localDate: string | null;
    knownPromptsVersion: string | null;
  },
): Promise<DeviceContext | null> {
  const { accountId, kidId } = input;
  const kid = await getKid(db, kidId);
  if (!kid || kid.account_id !== accountId) return null;

  const personaId = kid.active_persona?.id ?? null;
  const chosen = personaId ? await getPersona(db, personaId) : null;
  const day = input.localDate ? await getTranscriptByDay(db, kidId, input.localDate) : null;
  const defaults = await getDodiAIDefaults(serviceDb);
  const persona = chosen ?? (await getGlobalDefaultPersona(db));
  if (!persona) throw new Error("No default persona");
  const grant = persona.account_id
    ? await db
        .selectFrom("data_key_grants")
        .innerJoin("data_keys", "data_keys.id", "data_key_grants.key_id")
        .select(["data_key_grants.key_id", "data_key_grants.key_enc"])
        .where("data_key_grants.kid_id", "=", kidId)
        .where("data_keys.persona_id", "=", persona.id)
        .where("data_keys.account_id", "=", accountId)
        .where("data_keys.is_current", "=", true)
        .executeTakeFirst()
    : undefined;

  const companion = kid.companions.find((c) => c.id === kid.active_companion_id) ?? kid.companions[0];
  const prompts = devicePrompts(input.kind);
  return {
    account_id: accountId,
    kid: {
      id: kid.id,
      display_name: kid.display_name,
      birthdate: kid.birthdate,
      language: kid.language,
      parent_notes: kid.parent_notes,
      memory: kid.memory,
      memory_version: kid.memory_version,
      date_preferences: kid.date_preferences,
    },
    companion_name_enc: companion?.name_enc ?? null,
    persona: { id: persona.id, name: persona.name, soul: persona.soul },
    persona_grant: grant ?? null,
    day: day ? { local_date: day.local_date, version: day.version, content_enc: day.content_enc } : null,
    models: defaults
      ? {
          voice: {
            provider: defaults.voice.provider,
            model: defaults.voice.model,
            voice: defaults.voice.voice ?? null,
          },
          thinking: { provider: defaults.thinking.provider, model: defaults.thinking.model },
        }
      : null,
    prompts: prompts.version === input.knownPromptsVersion ? { version: prompts.version } : prompts,
  };
}
