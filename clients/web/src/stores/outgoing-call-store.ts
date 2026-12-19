/**
 * The call a parent places from this browser to a dodi device (see
 * `@dodi/calls`). It lives in this store, not in a screen, so it keeps going
 * while the parent moves around the app; the call card (`components/parent/
 * calls`) only shows it.
 */
import { createCallApi } from "@dodi/calls/call-api";
import { createCallsConfigStore } from "@dodi/calls/calls-config-store";
import { createOutgoingCall, isCallUnderWay } from "@dodi/calls/outgoing-call";
import { bindStore } from "@dodi/client-state/react";

import { dodi } from "@/lib/api";
import { createWebCallMedia } from "@/lib/calls/call-media";
import { clientState } from "@/lib/client-state";

const callApi = createCallApi({
  api: dodi,
  // The id this browser registered under Access: how the platform knows which client calls.
  getDeviceId: async () => (await clientState.deviceKeystore.load())?.deviceId ?? null,
});

const outgoingCall = createOutgoingCall({
  api: callApi,
  media: createWebCallMedia(),
  session: () => clientState.awaitSession(),
});
const callsConfig = createCallsConfigStore(callApi);

export const useOutgoingCallStore = bindStore(outgoingCall);
/** Whether calls are offered at all (the platform's switch). */
export const useCallsConfigStore = bindStore(callsConfig);

/**
 * The page is going away (closed, reloaded): take the call back with a request
 * that outlives the page, so the device stops ringing and this browser is not
 * "in a call" for the platform when it comes back.
 */
export function endCallOnPageHide(): void {
  const { phase, callId } = outgoingCall.getState();
  if (callId && isCallUnderWay(phase)) void callApi.end(callId, { keepalive: true });
}

// Sign-out, another account, a locked vault: the call and what was loaded belong to the family that was open.
clientState.vault.subscribe((state, previous) => {
  if (previous.status !== "unlocked" || state.status === "unlocked") return;
  void outgoingCall.getState().reset();
  callsConfig.getState().clear();
});
