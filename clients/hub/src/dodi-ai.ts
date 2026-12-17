/** Short-lived dodi AI access for this device (docs/device-protocol.md). */
import {
  API_VERSION,
  DeviceThinkingKeyResponseSchema,
  DeviceVoiceTokenResponseSchema,
  VERSION_HEADER,
  type DeviceThinkingKeyResponse,
  type DeviceVoiceTokenResponse,
} from "@dodi/billing-contract";

import { withTimeout } from "./connection";

/** Why there is none right now. */
export type AiRefusal = "not_available" | "insufficient_balance" | "key_locked" | "offline" | "failed";

export type AiAnswer<T> = { ok: true; value: T } | { ok: false; reason: AiRefusal };

export interface DodiAiAccess {
  voiceToken(): Promise<AiAnswer<DeviceVoiceTokenResponse>>;
  thinkingKey(): Promise<AiAnswer<DeviceThinkingKeyResponse>>;
}

export function createDodiAiAccess(options: {
  /** null: a self-hosted dodi without dodi AI. */
  aiUrl: string | null;
  getToken: () => Promise<string>;
  fetch?: typeof fetch;
}): DodiAiAccess {
  const { aiUrl, getToken } = options;
  const request = withTimeout(options.fetch ?? fetch);

  async function ask<T>(path: string, parse: (body: unknown) => T): Promise<AiAnswer<T>> {
    if (!aiUrl) return { ok: false, reason: "not_available" };
    let res: Response;
    try {
      res = await request(`${aiUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${await getToken()}`, [VERSION_HEADER]: API_VERSION },
      });
    } catch {
      return { ok: false, reason: "offline" };
    }
    if (res.status === 402) return { ok: false, reason: "insufficient_balance" };
    if (res.status === 403) return { ok: false, reason: "key_locked" };
    try {
      if (res.ok) return { ok: true, value: parse(await res.json()) };
    } catch {
      // An answer this version doesn't understand.
    }
    return { ok: false, reason: "failed" };
  }

  return {
    voiceToken: () => ask("/api/device/voice-token", (b) => DeviceVoiceTokenResponseSchema.parse(b)),
    thinkingKey: () => ask("/api/device/thinking-key", (b) => DeviceThinkingKeyResponseSchema.parse(b)),
  };
}
