import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/error-logs", () => ({ logServerError: vi.fn() }));

import { logServerError } from "@/lib/error-logs";

import { RTC_TOKEN_SECONDS, issueRtcToken, loadRtcConfig } from "./rtc-token";

const CONFIG = { url: "wss://rtc.example", apiKey: "key-1", apiSecret: "secret-1" };

const part = (token: string, index: number): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split(".")[index], "base64url").toString("utf8")) as Record<string, unknown>;

describe("rtc token", () => {
  it("lets one client into one room, signed with the secret", () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const token = issueRtcToken(CONFIG, { room: "call-1", identity: "client-1" }, now);
    const [header, payload, signature] = token.split(".");
    expect(createHmac("sha256", "secret-1").update(`${header}.${payload}`).digest("base64url")).toBe(signature);
    expect(part(token, 0)).toEqual({ alg: "HS256", typ: "JWT" });
    const issuedAt = now.getTime() / 1000;
    expect(part(token, 1)).toEqual({
      iss: "key-1",
      sub: "client-1",
      nbf: issuedAt - 10,
      exp: issuedAt + RTC_TOKEN_SECONDS,
      video: { room: "call-1", roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false },
    });
  });

  it("is useless with another secret", () => {
    const token = issueRtcToken(CONFIG, { room: "call-1", identity: "client-1" });
    const [header, payload, signature] = token.split(".");
    expect(createHmac("sha256", "other").update(`${header}.${payload}`).digest("base64url")).not.toBe(signature);
  });
});

describe("rtc config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(logServerError).mockClear();
  });

  it("is off without saying anything when nothing is set", () => {
    vi.stubEnv("RTC_SERVICE_URL", "");
    vi.stubEnv("RTC_API_KEY", "");
    vi.stubEnv("RTC_API_SECRET", "");
    expect(loadRtcConfig()).toBeNull();
    expect(logServerError).not.toHaveBeenCalled();
  });

  it("is off and says so when only part is set", () => {
    vi.stubEnv("RTC_SERVICE_URL", "wss://rtc.example");
    vi.stubEnv("RTC_API_KEY", "key-1");
    vi.stubEnv("RTC_API_SECRET", "");
    expect(loadRtcConfig()).toBeNull();
    expect(logServerError).toHaveBeenCalledTimes(1);
  });

  it("is on when all three are set", () => {
    vi.stubEnv("RTC_SERVICE_URL", "wss://rtc.example/");
    vi.stubEnv("RTC_API_KEY", "key-1");
    vi.stubEnv("RTC_API_SECRET", "secret-1");
    expect(loadRtcConfig()).toEqual(CONFIG);
  });
});
