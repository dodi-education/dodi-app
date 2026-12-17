import { z } from "zod";

import { InferenceProviderSchema } from "./keys";

/**
 * What a dodi device (explorer, dodi-bot) gets from `ai.dodi.app/api/device/*`
 * instead of `GET /api/keys`: access that runs out by itself. A device is
 * carried around and can be lost, so it never receives the account's key.
 *
 * Both endpoints are POST without a body, authorized with the device's
 * platform bearer. Refusals are those of `/api/keys` (402
 * `insufficient_balance`, 403 `key_locked`), plus 401 with code
 * `DEVICE_UNPAIRED` for a removed device and 429 when it asks too often.
 */

/**
 * `POST /api/device/voice-token`: opens one voice session (xAI ephemeral token,
 * used as the WebSocket subprotocol). It is needed to connect, not to stay
 * connected.
 */
export const DeviceVoiceTokenResponseSchema = z.object({
  provider: z.literal("xai"),
  token: z.string().min(1),
  expiresAt: z.string(),
});
export type DeviceVoiceTokenResponse = z.infer<typeof DeviceVoiceTokenResponseSchema>;

/**
 * `POST /api/device/thinking-key`: an inference key for the memory update after
 * a conversation. The provider stops accepting it at `expiresAt`.
 */
export const DeviceThinkingKeyResponseSchema = z.object({
  provider: InferenceProviderSchema,
  apiKey: z.string().min(1),
  expiresAt: z.string(),
});
export type DeviceThinkingKeyResponse = z.infer<typeof DeviceThinkingKeyResponseSchema>;
