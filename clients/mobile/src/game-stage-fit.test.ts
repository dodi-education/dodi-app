import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Bug: on an iPad the footer menu covered the lower part of a game (the answer
 * buttons sat under Home / Games / Snapshots / Friends). The kid's game view
 * does not scroll, and the stage was sized as "the column's full width at
 * 4:5": on a wide screen that is taller than the space above the footer.
 *
 * The play view measures the space it has for the stage and hands it to
 * GameStage, which sizes the card with `fitStage` (@dodi/games/stage, the
 * web's height-budget rule).
 */
const SRC = resolve(__dirname);
const read = (path: string): string => readFileSync(resolve(SRC, path), "utf8");

/** The `<GameStage …>` opening tag (braces balanced, so a `>` inside an attribute does not end it). */
function gameStageTag(source: string): string {
  const from = source.indexOf("<GameStage");
  if (from === -1) return "";
  let depth = 0;
  let end = from;
  for (; end < source.length; end++) {
    const ch = source[end];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) break;
  }
  return source.slice(from, end + 1);
}

describe("the kid's game stage fits above the footer menu", () => {
  it("GameStage sizes a stage that is given a box with fitStage", () => {
    const source = read("components/games/game-stage.tsx");
    expect(source).toMatch(/import \{[^}]*\bfitStage\b[^}]*\} from "@dodi\/games\/stage"/);
    expect(source).toContain("fitStage(");
  });

  it("the play view measures its stage area and passes it on", () => {
    const source = read("components/kid-games/game-play-view.tsx");
    expect(source).toContain("onLayout=");
    expect(gameStageTag(source)).toMatch(/\bfit=\{/);
  });
});
