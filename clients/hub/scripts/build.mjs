// Bundle the hub and everything it uses into one file, so a dodi-bot needs
// Node and this file, nothing else (dodi-bot's scripts/install.sh puts it there).
import { readFileSync } from "node:fs";

import { build } from "esbuild";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

await build({
  entryPoints: { "dodi-hub": "src/index.ts" },
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  banner: { js: "#!/usr/bin/env node" },
  define: { __DODI_HUB_VERSION__: JSON.stringify(version) },
  logLevel: "info",
});
