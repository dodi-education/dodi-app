/**
 * Whether calls are offered (`GET /api/calls/config`: the platform's switch
 * and its rtc server). Single-flight, loaded once per sign-in.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

import type { CallApi } from "./ports";

export interface CallsConfigState {
  isEnabled: boolean;
  loaded: boolean;
  load: (force?: boolean) => Promise<boolean>;
  clear: () => void;
}

export type CallsConfigStore = StoreApi<CallsConfigState>;

export function createCallsConfigStore(api: Pick<CallApi, "getConfig">): CallsConfigStore {
  let inFlight: Promise<boolean> | null = null;
  /** Changes on `clear`, so an answer for the previous sign-in is dropped. */
  let epoch = 0;

  return createStore<CallsConfigState>()((set, get) => ({
    isEnabled: false,
    loaded: false,

    load: async (force = false) => {
      if (get().loaded && !force) return get().isEnabled;
      if (inFlight && !force) return inFlight;

      const mine = epoch;
      const request = (async () => {
        const { is_enabled: isEnabled } = await api.getConfig();
        if (mine === epoch) set({ isEnabled, loaded: true });
        return isEnabled;
      })();
      inFlight = request;
      void request.finally(() => {
        if (inFlight === request) inFlight = null;
      });
      return request;
    },

    clear: () => {
      epoch += 1;
      inFlight = null;
      set({ isEnabled: false, loaded: false });
    },
  }));
}
