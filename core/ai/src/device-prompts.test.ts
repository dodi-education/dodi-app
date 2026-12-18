import { describe, expect, it, vi } from "vitest";

import vectors from "../../protocol/test-vectors/device-prompts.json";

import { devicePrompts, renderDevicePrompt, type DevicePromptPart, type DevicePromptValues } from "./device-prompts";
import { buildHomeVoiceContext } from "./dodi-context";
import { buildMemoryUpdateInstruction } from "./memory-prompt";

const today = new Date();
const iso = (yearsAgo: number, dayShift = 0): string => {
  const d = new Date(today.getFullYear() - yearsAgo, today.getMonth(), today.getDate() + dayShift);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Every combination that changes the instructions. */
function* children(): Generator<DevicePromptValues> {
  for (const childLanguage of ["de", "en"]) {
    for (const [personaName, companionName] of [
      ["Dodi", null],
      ["Dodi", "dodi"],
      ["Pirate", "dodi"],
      ["Pirate", "Captain Coco"],
      ["Pirate", null],
      ["Pirate", "  "],
    ] as const) {
      for (const childBirthdate of [null, iso(6, -40), iso(6), iso(0)]) {
        for (const memory of [null, "", "## Interests\n- Loves {{child_name}} and $& mangos"]) {
          for (const parentNotes of [null, "Shy at first"]) {
            yield {
              personaSoul: "# Soul\nBe kind. {{memory}}",
              personaName,
              companionName,
              childName: "Mia",
              childBirthdate,
              childLanguage,
              memory,
              parentNotes,
            };
          }
        }
      }
    }
  }
}

describe("device prompts", () => {
  it("render exactly what the apps send, for every kind of child", () => {
    const prompts = devicePrompts("globe");
    let count = 0;
    for (const values of children()) {
      const { systemInstruction } = buildHomeVoiceContext({
        ...values,
        companionName: values.companionName ?? undefined,
        gameCatalog: [],
      });
      expect(renderDevicePrompt(prompts, prompts.voice, values)).toBe(systemInstruction);
      expect(renderDevicePrompt(prompts, prompts.memory, values)).toBe(buildMemoryUpdateInstruction(values.personaSoul));
      count += 1;
    }
    expect(count).toBe(2 * 6 * 4 * 3 * 2);
  });

  it("tell a dodi without a screen what it can't do", () => {
    const explorer = devicePrompts("explorer");
    const [values] = children();
    const text = renderDevicePrompt(explorer, explorer.voice, values);
    expect(text).toContain("no screen");
    expect(text.startsWith(renderDevicePrompt(explorer, devicePrompts("globe").voice, values))).toBe(true);
  });

  it("have a version that follows the texts, and hold nothing personal", () => {
    expect(devicePrompts("globe")).toEqual(devicePrompts("globe"));
    expect(devicePrompts("globe").version).not.toBe(devicePrompts("explorer").version);
    const names = [...JSON.stringify(devicePrompts("explorer")).matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]);
    expect([...new Set(names)].sort()).toEqual(
      ["child_age", "child_name", "companion_name", "language_name", "memory", "parent_notes", "persona_soul"].sort(),
    );
  });

  it("render the shared test vectors (docs/device-protocol.md)", () => {
    vi.useFakeTimers({ now: new Date(`${vectors.today}T12:00:00`) });
    try {
      for (const { values, rendered } of vectors.cases) {
        expect(renderDevicePrompt(vectors, vectors.parts as DevicePromptPart[], values)).toBe(rendered);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
