/**
 * The platform's call routes as a parent's client uses them
 * (`@dodi/protocol/calls`). Every request names this install with the
 * `x-dodi-device-id` header: the platform finds the calling client's row
 * through it, to know who must not ring and whose call it is.
 */
import type { PlatformApi } from "@dodi/client-state/platform";
import {
  CallJoinSchema,
  CallSchema,
  CallsConfigSchema,
  type CallView,
  type CallsConfig,
  type StartCallRequest,
} from "@dodi/protocol/calls";
import { CURRENT_DEVICE_HEADER } from "@dodi/protocol/client-headers";

import type { CallApi, StartCallRefusal, StartCallResult } from "./ports";

export interface CallApiDeps {
  api: Pick<PlatformApi, "request">;
  /** This install's device id (the one it registered under Access), or null before it has one. */
  getDeviceId: () => Promise<string | null>;
}

const REFUSALS: Record<string, StartCallRefusal> = {
  NOT_ENABLED: "not_enabled",
  BUSY: "busy",
  NOT_REACHABLE: "not_reachable",
  UNKNOWN_CLIENT: "unknown_client",
};

export function createCallApi({ api, getDeviceId }: CallApiDeps): CallApi {
  async function headers(): Promise<Record<string, string> | null> {
    const deviceId = await getDeviceId().catch(() => null);
    return deviceId ? { [CURRENT_DEVICE_HEADER]: deviceId } : null;
  }

  return {
    async getConfig(): Promise<CallsConfig> {
      try {
        const res = await api.request("/api/calls/config");
        const parsed = res.ok ? CallsConfigSchema.safeParse(await res.json()) : null;
        return parsed?.success ? parsed.data : { is_enabled: false };
      } catch {
        return { is_enabled: false };
      }
    },

    async start(request: StartCallRequest): Promise<StartCallResult> {
      const own = await headers();
      if (!own) return { ok: false, code: "unknown_client" };
      try {
        const res = await api.request("/api/calls", {
          method: "POST",
          headers: { ...own, "content-type": "application/json" },
          body: JSON.stringify(request),
        });
        const body: unknown = await res.json().catch(() => null);
        if (res.ok) {
          const parsed = CallJoinSchema.safeParse(body);
          return parsed.success ? { ok: true, join: parsed.data } : { ok: false, code: "failed" };
        }
        const code = (body as { code?: unknown } | null)?.code;
        return { ok: false, code: (typeof code === "string" && REFUSALS[code]) || "failed" };
      } catch {
        return { ok: false, code: "failed" };
      }
    },

    async get(callId: string): Promise<CallView | null> {
      const own = await headers();
      if (!own) return null;
      try {
        const res = await api.request(`/api/calls/${encodeURIComponent(callId)}`, { headers: own });
        if (!res.ok) return null;
        const parsed = CallSchema.safeParse(await res.json());
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },

    async end(callId: string, options?: { keepalive?: boolean }): Promise<void> {
      const own = await headers();
      if (!own) return;
      try {
        await api.request(`/api/calls/${encodeURIComponent(callId)}/end`, {
          method: "POST",
          headers: own,
          keepalive: options?.keepalive === true,
        });
      } catch {
        // The platform ends a call nobody is in by itself.
      }
    },
  };
}
