/**
 * The rtc server: where the audio of a call goes through, as frames the two
 * ends encrypt themselves. The platform never talks to it; it only signs the
 * token that lets one client into the room of one call. This is the only file
 * that knows the server is LiveKit (its access token is a HS256 JWT signed
 * with the API secret).
 *
 * Config follows the screenshot-service convention: all three vars set ⇒
 * enabled, none ⇒ calls are quietly off (self-host default), some ⇒ operator
 * mistake, logged and off.
 */
import { createHmac } from "node:crypto";

import { logServerError } from "@/lib/error-logs";

export interface RtcConfig {
  /** Public WebSocket URL the clients connect to, e.g. wss://rtc.dodi.app. */
  url: string;
  apiKey: string;
  apiSecret: string;
}

export function loadRtcConfig(): RtcConfig | null {
  const url = process.env.RTC_SERVICE_URL?.trim() ?? "";
  const apiKey = process.env.RTC_API_KEY?.trim() ?? "";
  const apiSecret = process.env.RTC_API_SECRET?.trim() ?? "";
  if (!url && !apiKey && !apiSecret) return null;
  if (!url || !apiKey || !apiSecret) {
    logServerError(
      "lib/rtc-token#config",
      new Error("rtc service misconfigured: set RTC_SERVICE_URL, RTC_API_KEY and RTC_API_SECRET"),
    );
    return null;
  }
  return { url: url.replace(/\/+$/, ""), apiKey, apiSecret };
}

/** Long enough to connect and to reconnect after a dropout, short enough to be useless later. */
export const RTC_TOKEN_SECONDS = 10 * 60;

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * A token for one client and one room: join, publish and subscribe, nothing
 * else. `identity` is the client's own entry (authorized_clients.id), so the
 * rtc server learns no name.
 */
export function issueRtcToken(
  config: RtcConfig,
  grant: { room: string; identity: string; ttlSeconds?: number },
  now: Date = new Date(),
): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: config.apiKey,
    sub: grant.identity,
    nbf: issuedAt - 10,
    exp: issuedAt + (grant.ttlSeconds ?? RTC_TOKEN_SECONDS),
    video: {
      room: grant.room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    },
  })}`;
  return `${body}.${createHmac("sha256", config.apiSecret).update(body).digest("base64url")}`;
}
