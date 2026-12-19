/**
 * Calls: end-to-end encrypted audio calls between a family's clients. This is
 * the wire contract of `/api/calls/*`, shared by the platform routes and the
 * clients; the Orb firmware (dodi-orb) follows the same shapes, written down
 * in docs/device-protocol.md.
 *
 * A call runs from one client to one paired device. The platform only does
 * the signalling. The caller makes a call key, seals it for the other end and
 * hands the sealed value to the platform with the call; both ends give the
 * opened key to the rtc library, which encrypts every audio frame with it.
 * The rtc server relays the frames and can read none of them.
 *
 * The call key is 32 random bytes. Sealed, it is an `enc:v1:` record whose
 * plaintext is the key as base64url without padding; that same text is what
 * both ends pass to the rtc library as the shared key.
 */
import { z } from "zod/v4";

import type { AuthorizedClientKind, CallRingStatus, CallStatus } from "@dodi/types/database";

/** Must match the `calls_status_check` CHECK constraint. */
export const CALL_STATUSES = [
  "ringing",
  "answered",
  "declined",
  "missed",
  "cancelled",
  "ended",
] as const satisfies readonly CallStatus[];

/** Must match the `call_rings_status_check` CHECK constraint. */
export const CALL_RING_STATUSES = [
  "ringing",
  "answered",
  "declined",
  "unavailable",
  "stopped",
] as const satisfies readonly CallRingStatus[];

/** A call that is still ringing or running. */
export const LIVE_CALL_STATUSES = ["ringing", "answered"] as const satisfies readonly CallStatus[];

/** The kinds of client that can place a call. */
export const CALLER_KINDS = ["orb", "browser", "app"] as const satisfies readonly AuthorizedClientKind[];
export type CallerKind = (typeof CALLER_KINDS)[number];

/** The kinds of device that can be called. */
export const CALL_TARGET_KINDS = ["orb", "explorer"] as const satisfies readonly AuthorizedClientKind[];
export type CallTargetKind = (typeof CALL_TARGET_KINDS)[number];

/** How long a call rings before it counts as missed. */
export const RING_TIMEOUT_SECONDS = 45;
/** The longest a call runs before the platform ends it. */
export const MAX_CALL_SECONDS = 60 * 60;
/** How often a caller without a live channel (the app) reads the call while it rings. */
export const RING_POLL_SECONDS = 2;

/** Bytes of a call key. */
export const CALL_KEY_BYTES = 32;

/** Must match `calls_sealed_call_key_check`. */
export const SealedCallKeySchema = z.string().startsWith("enc:v1:").max(400);

export const CallSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(CALL_STATUSES),
  caller_client_id: z.string().uuid(),
  caller_kind: z.enum(CALLER_KINDS),
  /** The devices asked to ring. Also the participant identities on the rtc server, with the caller's. */
  callee_client_ids: z.array(z.string().uuid()),
  /** Only while the call is live, and only for its ends. */
  sealed_call_key: SealedCallKeySchema.nullable(),
  created_at: z.string(),
  answered_at: z.string().nullable(),
  ended_at: z.string().nullable(),
});
export type CallView = z.infer<typeof CallSchema>;

/** A device that can be called. `name` is what the device called itself; the kids say whose it is. */
export const CallTargetSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(CALL_TARGET_KINDS),
  name: z.string().nullable(),
  kid_ids: z.array(z.string().uuid()),
});
export type CallTarget = z.infer<typeof CallTargetSchema>;

/** GET /api/calls/targets (devices). */
export const CallTargetsResponseSchema = z.object({
  is_enabled: z.boolean(),
  targets: z.array(CallTargetSchema),
});
export type CallTargetsResponse = z.infer<typeof CallTargetsResponseSchema>;

/** GET /api/calls/config (parents). */
export const CallsConfigSchema = z.object({ is_enabled: z.boolean() });
export type CallsConfig = z.infer<typeof CallsConfigSchema>;

/** PUT /api/calls/availability (devices): whether this device takes calls. */
export const CallAvailabilityRequestSchema = z.object({ can_take_calls: z.boolean() });
export type CallAvailabilityRequest = z.infer<typeof CallAvailabilityRequestSchema>;

/** POST /api/calls. */
export const StartCallRequestSchema = z.object({
  callee_client_id: z.string().uuid(),
  sealed_call_key: SealedCallKeySchema,
});
export type StartCallRequest = z.infer<typeof StartCallRequestSchema>;

/** What an end needs to join: the call and its way into the room. */
export const CallJoinSchema = z.object({
  call: CallSchema,
  rtc: z.object({
    /** WebSocket URL of the rtc server. */
    url: z.string().min(1),
    /** Opens the room of this call for this client, for a few minutes. */
    token: z.string().min(1),
  }),
});
export type CallJoin = z.infer<typeof CallJoinSchema>;

/** POST /api/calls/[id]/decline. `unavailable`: the device could not ring (night mode, an alarm). */
export const DeclineCallRequestSchema = z.object({
  reason: z.enum(["declined", "unavailable"]).optional(),
});
export type DeclineCallRequest = z.infer<typeof DeclineCallRequestSchema>;

/** Error codes of the call routes (`{ error, code }`, code in upper case). */
export const CALL_ERROR_CODES = ["not_enabled", "not_found", "not_reachable", "busy", "not_ringing"] as const;
export type CallErrorCode = (typeof CALL_ERROR_CODES)[number];
