/**
 * The prompts for dodi devices that can't run this package (the explorer's
 * firmware is C). The platform can't compose them either: name, memory and
 * notes are sealed. So it hands out templates without any personal data, and
 * the device fills them in after opening its child's fields.
 *
 * The texts come from the same builders the apps use (dodi-context,
 * memory-prompt), with placeholders in place of the values. A test renders the
 * templates for many children and compares with the builders' own output, so
 * the two can't drift apart.
 *
 * Rendering, in any language: keep the parts whose `when` holds, join them with
 * "\n", then replace every `{{name}}` once (never inside a value just filled
 * in). `version` changes with the texts, so a device can keep its copy.
 */
import {
  buildAddressingSection,
  buildBirthdaySectionFull,
  buildMemorySection,
  buildNameSection,
  buildParentNotesSection,
  calculateChildAge,
  getLanguageDisplayName,
  isTodayBirthday,
  type DodiContextInput,
} from "./dodi-context";
import { buildMemoryUpdateInstruction } from "./memory-prompt";
import { greetingText } from "./voice/voice-client";

export type DevicePromptCondition =
  /** The companion has a name of its own that differs from the persona's. */
  | "has_own_name"
  | "has_memory"
  | "no_memory"
  | "has_parent_notes"
  /** The birthdate gives an age of at least one year. */
  | "has_age"
  | "is_birthday"
  /** The companion answers to "dodi" (any case), and the child speaks German / another language. */
  | "is_dodi_german"
  | "is_dodi_other"
  /** It answers to any other name. */
  | "is_other_name";

export interface DevicePromptPart {
  when?: DevicePromptCondition;
  text: string;
}

export interface DevicePrompts {
  version: string;
  /** The voice session's instructions. */
  voice: DevicePromptPart[];
  /** What the device says first, on the child's behalf (not shown to anyone). */
  greetings: { long: string; short: string; birthday: string };
  /** System instruction of the memory update. */
  memory: DevicePromptPart[];
  /** `kids.language` → `{{language_name}}`; anything else is the fallback. */
  languages: { de: string; fallback: string };
}

/** What a device fills in. Every value is plaintext only on the device. */
export interface DevicePromptValues {
  personaSoul: string;
  personaName: string;
  /** The companion's own name; "" or null when it has none. */
  companionName: string | null;
  childName: string;
  childBirthdate: string | null;
  childLanguage: string;
  memory: string | null;
  parentNotes: string | null;
}

/** For a dodi without a screen: what it can't do, so it doesn't offer it. */
const NO_SCREEN_SECTION = [
  "",
  "## Your Body",
  "You live in a small toy figure that the child carries around. You have a voice, ears and a glowing base, but no screen. Never offer to show a picture, open a game or point at something on a screen. Suggest things to do with your voice instead: stories, riddles, songs, questions, and things to find or move to outside.",
];

const PLACEHOLDERS: DodiContextInput = {
  personaSoul: "{{persona_soul}}",
  personaName: "{{persona_name}}",
  companionName: "{{companion_name}}",
  childName: "{{child_name}}",
  childBirthdate: null,
  childLanguage: "en",
  memory: "{{memory}}",
  parentNotes: "{{parent_notes}}",
};

const join = (lines: string[]): string => lines.join("\n");

function voiceParts(kind: "explorer" | "globe"): DevicePromptPart[] {
  const named = (companionName: string, childLanguage: string): string =>
    join(buildAddressingSection({ ...PLACEHOLDERS, companionName, childLanguage }));
  return [
    { text: "{{persona_soul}}" },
    { when: "has_own_name", text: join(buildNameSection(PLACEHOLDERS)) },
    { when: "has_memory", text: join(buildMemorySection(PLACEHOLDERS.memory)) },
    { when: "no_memory", text: join(buildMemorySection(null)) },
    { when: "has_parent_notes", text: join(buildParentNotesSection(PLACEHOLDERS.parentNotes)) },
    { text: join(["", "## Current Session Context", "- Child's name: {{child_name}}"]) },
    { when: "has_age", text: "- Child's age: {{child_age}} years old" },
    { text: "- Language: {{language_name}}" },
    // The three texts differ in how the name may be misheard; "dodi" itself is
    // written into them as the child's companion spells it.
    { when: "is_dodi_german", text: named("dodi", "de").replaceAll('"dodi"', '"{{companion_name}}"') },
    { when: "is_dodi_other", text: named("dodi", "en").replaceAll('"dodi"', '"{{companion_name}}"') },
    { when: "is_other_name", text: named("{{companion_name}}", "en") },
    { when: "is_birthday", text: join(buildBirthdaySectionFull("{{child_name}}")) },
    ...(kind === "explorer" ? [{ text: join(NO_SCREEN_SECTION) }] : []),
  ];
}

/** A short, stable fingerprint of the texts (FNV-1a, not a security feature). */
function fingerprint(value: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(value)) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function devicePrompts(kind: "explorer" | "globe"): DevicePrompts {
  const prompts = {
    voice: voiceParts(kind),
    greetings: { long: greetingText("long"), short: greetingText("short"), birthday: greetingText("birthday") },
    memory: [{ text: buildMemoryUpdateInstruction("{{persona_soul}}") }],
    languages: { de: getLanguageDisplayName("de"), fallback: getLanguageDisplayName("en") },
  };
  return { version: fingerprint(prompts), ...prompts };
}

/** Fill a template in. The reference for other implementations (see the test vectors). */
export function renderDevicePrompt(
  prompts: Pick<DevicePrompts, "languages">,
  parts: readonly DevicePromptPart[],
  values: DevicePromptValues,
): string {
  const ownName = values.companionName?.trim() ?? "";
  const answersTo = ownName || values.personaName;
  const age = calculateChildAge(values.childBirthdate);
  const isDodi = /^dodi$/i.test(answersTo);
  const isGerman = values.childLanguage === "de";
  const holds: Record<DevicePromptCondition, boolean> = {
    has_own_name: ownName !== "" && ownName !== values.personaName,
    has_memory: Boolean(values.memory),
    no_memory: !values.memory,
    has_parent_notes: Boolean(values.parentNotes),
    has_age: age !== null,
    is_birthday: isTodayBirthday(values.childBirthdate),
    is_dodi_german: isDodi && isGerman,
    is_dodi_other: isDodi && !isGerman,
    is_other_name: !isDodi,
  };
  const filled: Record<string, string> = {
    persona_soul: values.personaSoul,
    persona_name: values.personaName,
    companion_name: answersTo,
    child_name: values.childName,
    child_age: String(age ?? ""),
    language_name: isGerman ? prompts.languages.de : prompts.languages.fallback,
    memory: values.memory ?? "",
    parent_notes: values.parentNotes ?? "",
  };
  return parts
    .filter((part) => part.when === undefined || holds[part.when])
    .map((part) => part.text)
    .join("\n")
    .replace(/\{\{([a-z_]+)\}\}/g, (whole, name: string) => filled[name] ?? whole);
}
