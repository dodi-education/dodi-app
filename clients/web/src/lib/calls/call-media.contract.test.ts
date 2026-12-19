import { describeCallMediaContract } from "@dodi/calls/call-media.contract";

import { createWebCallMedia } from "./call-media";

// The browser's adapter on the shared fake of `livekit-client` (no rtc stack
// runs under Node). The fake has the members the adapter uses and nothing else.
describeCallMediaContract("web", (fake) => {
  let isMicrophoneDenied = false;
  return {
    port: createWebCallMedia({
      loadRtc: async () => fake.module as unknown as typeof import("livekit-client"),
      createWorker: () => fake.createWorker() as Worker,
      promptMicrophone: async () => {
        if (isMicrophoneDenied) throw new Error("NotAllowedError");
      },
      audioSink: { add: () => {}, remove: () => {} },
    }),
    denyMicrophone: () => {
      isMicrophoneDenied = true;
    },
  };
});
