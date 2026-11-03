import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const MOBILE_DIR = fileURLToPath(new URL("..", import.meta.url).href);
const MODULES_DIR = join(MOBILE_DIR, "modules");

/** The local modules' native sources (Gradle's build output excluded). */
function nativeSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "build" ? [] : nativeSources(path);
    return /\.(swift|m|mm|h|podspec|kt|java|gradle|xml)$/.test(entry.name) ? [path] : [];
  });
}

function ignoredByGit(paths: string[]): string[] {
  try {
    const out = execFileSync("git", ["check-ignore", "--stdin"], {
      cwd: MOBILE_DIR,
      input: paths.join("\n"),
      encoding: "utf8",
    });
    return out.split("\n").filter(Boolean);
  } catch (error) {
    // Exit status 1: nothing is ignored.
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

function isGitCheckout(): boolean {
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: MOBILE_DIR, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// EAS uploads only what git doesn't ignore. A native source the .gitignore
// catches (its `ios/`/`android/` once matched modules/*/ios too) builds fine
// locally but is missing from every EAS build, where the module then silently
// isn't there: background builds were never protected on iOS.
describe.skipIf(!isGitCheckout())("local native modules", () => {
  it("are not ignored by git, so EAS builds include them", () => {
    const sources = nativeSources(MODULES_DIR);
    expect(sources.length).toBeGreaterThan(0);
    const ignored = ignoredByGit(sources).map((path) => relative(MOBILE_DIR, path));
    expect(ignored).toEqual([]);
  });
});
