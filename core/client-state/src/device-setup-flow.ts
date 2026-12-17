/**
 * The "Add device" dialog's state, shared by the web and the app: fill in the
 * form, show the code until a device turns up, done. And what removing a
 * device takes, depending on whether it was lost.
 *
 * The Wi-Fi details are not in here: the dialog holds them while it is open.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

import type { PairedDeviceKind } from "@dodi/protocol/device-pairing";

import { revokeAccess, type AuthorizedClientView } from "./authorized-clients";
import { SETUP_POLL_MS, type DevicePairing, type DeviceSetupHandle, type SetupProgress, type StartError } from "./device-pairing";
import type { KeyConversion } from "./key-conversion";
import type { PlatformApi } from "./platform";

export type SetupFlowError = StartError | Exclude<SetupProgress, "waiting" | "connected">;

export interface DeviceSetupFlowState {
  step: "form" | "code" | "connected";
  isStarting: boolean;
  setup: DeviceSetupHandle | null;
  /** Why the last attempt ended; shown above the form. */
  error: SetupFlowError | null;
  start(input: { kind: PairedDeviceKind; kidId: string }): Promise<void>;
  /** The dialog closes: a code nobody used dies with it. */
  close(): void;
}

export type DeviceSetupFlow = StoreApi<DeviceSetupFlowState>;

const IDLE = { step: "form", isStarting: false, setup: null, error: null } as const;

export function createDeviceSetupFlow(
  pairing: Pick<DevicePairing, "start" | "check" | "cancel">,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): DeviceSetupFlow {
  /** Grows with every start and close: an answer for an earlier one is ignored. */
  let run = 0;

  return createStore<DeviceSetupFlowState>()((set, get) => {
    async function waitForDevice(setup: DeviceSetupHandle, mine: number): Promise<void> {
      for (;;) {
        await wait(SETUP_POLL_MS);
        if (run !== mine) return;
        const progress = await pairing.check(setup);
        if (run !== mine) return;
        if (progress === "waiting") continue;
        set(progress === "connected" ? { ...IDLE, step: "connected" } : { ...IDLE, error: progress });
        return;
      }
    }

    return {
      ...IDLE,

      start: async (input) => {
        if (get().isStarting) return;
        const mine = (run += 1);
        set({ ...IDLE, isStarting: true });
        const started = await pairing.start(input);
        if (run !== mine) {
          if (!("error" in started)) void pairing.cancel(started);
          return;
        }
        if ("error" in started) {
          set({ ...IDLE, error: started.error });
          return;
        }
        set({ ...IDLE, step: "code", setup: started });
        void waitForDevice(started, mine);
      },

      close: () => {
        run += 1;
        const { setup } = get();
        set(IDLE);
        if (setup) void pairing.cancel(setup);
      },
    };
  });
}

/** The `access` message key for each way a setup can end. */
export const SETUP_ERROR_KEYS: Record<SetupFlowError, string> = {
  vault_locked: "inviteVaultLocked",
  rate_limited: "errorRateLimited",
  kid_not_ready: "deviceKidNotReady",
  failed: "errorFailed",
  wrong_code: "deviceWrongCode",
  expired: "deviceExpired",
};

/** The `access` message key of each device's name. */
export const DEVICE_KIND_KEYS: Record<PairedDeviceKind, string> = {
  robot: "kindRobot",
  explorer: "kindExplorer",
};

export type RemoveDeviceOutcome =
  | "removed"
  /** Removed, and its kid's data moved to a new key. */
  | "replaced"
  /** Removed, but the new key could not be made or not everything moved yet. Try again. */
  | "replace_failed"
  | "failed";

/**
 * Remove a dodi device. It is refused from its next request on. `isLost`: it
 * may be in someone else's hands, so an explorer's kid gets a new key as well
 * (always after removing it, or it would be handed the new one).
 */
export async function removeDevice(
  deps: { api: PlatformApi; keyConversion: KeyConversion },
  client: Pick<AuthorizedClientView, "id" | "kind" | "kid_ids">,
  isLost: boolean,
): Promise<RemoveDeviceOutcome> {
  if (!(await revokeAccess(deps, client)).ok) return "failed";
  const [kidId] = client.kid_ids;
  if (!isLost || client.kind !== "explorer" || !kidId) return "removed";
  try {
    const result = await deps.keyConversion.replaceKidKey(kidId);
    return result.status === "done" ? "replaced" : "replace_failed";
  } catch {
    return "replace_failed";
  }
}
