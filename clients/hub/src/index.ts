/** dodi-hub: the service that runs beside the screen program on a dodi-bot. */
import { homedir, hostname } from "node:os";
import path from "node:path";

import { createHub } from "./hub";
import { serveHub } from "./socket";
import { createHubStore } from "./store";

declare const __DODI_HUB_VERSION__: string | undefined;
const VERSION = typeof __DODI_HUB_VERSION__ === "string" ? __DODI_HUB_VERSION__ : "dev";

const env = process.env;
const trimUrl = (url: string): string => url.replace(/\/+$/, "");
const apiUrl = trimUrl(env.DODI_API_URL || "https://platform.dodi.app");
// Set but empty: a self-hosted dodi without dodi AI.
const aiUrl = env.DODI_AI_URL === "" ? null : trimUrl(env.DODI_AI_URL ?? "https://ai.dodi.app");
const dataDir = env.DODI_HUB_DATA || env.STATE_DIRECTORY || path.join(homedir(), ".local/share/dodi-hub");
const socketPath =
  env.DODI_HUB_SOCKET || path.join(env.RUNTIME_DIRECTORY || env.XDG_RUNTIME_DIR || "/tmp", "dodi-hub.sock");

// Only what happened, never what was said or who it was about (this goes to the journal).
const log = (message: string): void => console.log(message);

if (process.argv.includes("--version")) {
  console.log(VERSION);
} else {
  const hub = createHub({ apiUrl, aiUrl, store: createHubStore(dataDir), deviceName: hostname().slice(0, 80), log });
  const server = await serveHub(hub, socketPath);
  hub.start();
  log(`dodi-hub ${VERSION} listens on ${socketPath}`);

  const stop = (): void => {
    hub.stop();
    server.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
