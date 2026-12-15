import type {
  AIModel,
  AIProviderDefinition,
  AIProviderId,
  ModelPickerCapability,
} from "@dodi/types/ai";

/** Aspect ratios Venice's Grok Imagine models accept (from the /models constraints). */
const VENICE_GROK_IMAGINE_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "3:4", "3:2", "2:3"];

/** Aspect ratios Venice's Nano Banana 3 accepts (from the /models constraints). */
const VENICE_NANO_BANANA_3_ASPECT_RATIOS = [
  "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:1", "8:1",
  "4:5", "3:4", "2:3", "9:16", "1:4", "1:8",
];

/**
 * The model registry this build ships with. At runtime the server-sent
 * catalog (`model-catalog.ts`) is merged over it, so read the live list
 * through `getAIProviders()` / `getProviderDefinition()`, never this constant,
 * outside the merge itself and the server (which has no catalog applied).
 */
export const BUILT_IN_AI_PROVIDERS: AIProviderDefinition[] = [
  {
    id: "gemini",
    name: "Google Gemini",
    supportsVoice: true,
    supportsLiveStreaming: true,
    supportsThinking: true,
    supportsImage: true,
    supportsAgentic: false,
    // Newest first per capability: the config UI seeds the first matching model.
    models: [
      // Live API (native audio). 4 Live replaces both 3.8 Live models on the
      // same BidiGenerateContent socket and setup shape. Tool calls default to
      // NON_BLOCKING, which the Live client pins back to BLOCKING; that only
      // works with thinkingLevel omitted (MINIMAL), so we never send one.
      // The 3.8 models stay listed: still served, no shutdown date yet.
      {
        id: "gemini-4-live",
        name: "Gemini 4 Live (Native Audio)",
        capabilities: ["voice", "text", "live"],
      },
      {
        id: "gemini-3.8-live",
        name: "Gemini 3.8 Live (Native Audio)",
        capabilities: ["voice", "text", "live"],
      },
      {
        id: "gemini-3.8-live-extended-thinking",
        name: "Gemini 3.8 Live Extended Thinking",
        capabilities: ["voice", "text", "live"],
      },
      {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      // Gemini 4 text models sit below 3.8 Flash, which stays the seed for a
      // fresh pick until they are verified on our thinking tasks.
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      {
        id: "gemini-4-carbon",
        name: "Gemini 4 Carbon",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro (Preview)",
        capabilities: ["text", "thinking"],
      },
      {
        id: "gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        capabilities: ["text", "thinking"],
      },
      // Nano Banana 2.1 stays the seed: Nano Banana 3 has no free tier, so a
      // free-tier key would fail on it out of the box.
      {
        id: "gemini-nano-banana-2.1",
        name: "Nano Banana 2.1",
        capabilities: ["image"],
      },
      {
        id: "gemini-nano-banana-3",
        name: "Nano Banana 3",
        capabilities: ["image"],
      },
      {
        id: "gemini-3.1-flash-image",
        name: "Nano Banana 2 (Gemini 3.1 Flash Image)",
        capabilities: ["image"],
      },
      {
        id: "gemini-3-pro-image",
        name: "Nano Banana Pro (Gemini 3 Pro Image)",
        capabilities: ["image"],
      },
    ],
    voices: [
      { id: "Leda", name: "Leda" },
      { id: "Puck", name: "Puck" },
      { id: "Charon", name: "Charon" },
      { id: "Kore", name: "Kore" },
      { id: "Fenrir", name: "Fenrir" },
      { id: "Aoede", name: "Aoede" },
      { id: "Orus", name: "Orus" },
      { id: "Zephyr", name: "Zephyr" },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    supportsVoice: false,
    supportsLiveStreaming: false,
    supportsThinking: true,
    supportsImage: false,
    supportsAgentic: true,
    // Current generation first (the config UI seeds models[0]); Opus 4.8 and
    // Sonnet 4.6 stay listed as still-served legacy picks. Haiku 4.5 is gone:
    // only guaranteed until 2026-10-15. All of these think adaptively and
    // reject sampling params (temperature/top_p/top_k), which we never send.
    models: [
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-fable-5-1",
        name: "Claude Fable 5.1",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-opus-4-8",
        name: "Claude Opus 4.8",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 64_000,
      },
    ],
    voices: [],
  },
  {
    id: "xai",
    name: "xAI Grok",
    supportsVoice: true,
    supportsLiveStreaming: true,
    supportsThinking: true,
    supportsImage: true,
    supportsAgentic: true,
    models: [
      // Voice Agent API (OpenAI-Realtime-compatible). `grok-voice-latest` is the
      // stable alias that always points at the newest voice model.
      {
        id: "grok-voice-latest",
        name: "Grok Voice",
        capabilities: ["voice", "live"],
      },
      // Text/reasoning models drive thinking + the game-coding agent (Grok
      // supports OpenAI-style tool calling), listed newest first: the config UI
      // seeds models[0] for a capability, so `grok-4.7` (xAI's current flagship)
      // is what a fresh BYOK selection picks. `grok-4-fast-reasoning` was
      // retired 2026-05-15 (xAI now serves it as grok-4.3), so it is not listed.
      {
        id: "grok-4.7",
        name: "Grok 4.7",
        capabilities: ["text", "thinking", "agentic"],
      },
      {
        id: "grok-4.6",
        name: "Grok 4.6",
        capabilities: ["text", "thinking", "agentic"],
      },
      {
        id: "grok-4.5",
        name: "Grok 4.5",
        capabilities: ["text", "thinking", "agentic"],
      },
      {
        id: "grok-4.3",
        name: "Grok 4.3",
        capabilities: ["text", "thinking", "agentic"],
      },
      // Image generation (Grok Imagine, OpenAI images-API-compatible). The Pro
      // model was retired 2026-05-15 (xAI redirects it to 2.0).
      {
        id: "grok-imagine-image-2.0",
        name: "Grok Imagine 2.0",
        capabilities: ["image"],
      },
      {
        id: "grok-imagine-image",
        name: "Grok Imagine",
        capabilities: ["image"],
      },
    ],
    voices: [
      // Ara is the default (first entry) — the config UI seeds voices[0].
      { id: "ara", name: "Ara" },
      { id: "eve", name: "Eve" },
      { id: "rex", name: "Rex" },
      { id: "sal", name: "Sal" },
      { id: "leo", name: "Leo" },
    ],
  },
  {
    // Venice — OpenAI-compatible gateway (privacy-first, no prompt retention)
    // for many upstream text and image models; no realtime voice. Curated
    // list: tool-calling text models that can drive the game agent, newest
    // and strongest first (the config UI seeds models[0] for a capability).
    // Ids are Venice's own (hyphenated, e.g. `grok-4-3`, not xAI's `grok-4.3`).
    // Output caps are Venice's `maxCompletionTokens`: several sit below the
    // 64k fallback, and requesting more is a 400.
    id: "venice",
    name: "Venice",
    supportsVoice: false,
    supportsLiveStreaming: false,
    supportsThinking: true,
    supportsImage: true,
    supportsAgentic: true,
    models: [
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-fable-5-2",
        name: "Claude Fable 5.2",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "grok-4-7",
        name: "Grok 4.7",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "grok-4-5",
        name: "Grok 4.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 32_000,
      },
      {
        id: "grok-4-3",
        name: "Grok 4.3",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 32_000,
      },
      // Gemini 4 on Venice: thinking only until verified as a game agent.
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        capabilities: ["text", "thinking"],
        maxOutputTokens: 65_536,
      },
      {
        id: "kimi-k2-6",
        name: "Kimi K2.6",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 65_536,
      },
      {
        id: "zai-org-glm-5-2",
        name: "GLM 5.2",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 32_768,
      },
      // Images: the cheapest solid model stays first (the seed for a fresh
      // pick); Nano Banana 3 costs roughly 4x Grok Imagine per 1K image.
      {
        id: "grok-imagine-image",
        name: "Grok Imagine",
        capabilities: ["image"],
        aspectRatios: VENICE_GROK_IMAGINE_ASPECT_RATIOS,
      },
      {
        id: "nano-banana-3",
        name: "Nano Banana 3",
        capabilities: ["image"],
        aspectRatios: VENICE_NANO_BANANA_3_ASPECT_RATIOS,
      },
      {
        id: "grok-imagine-image-2-0",
        name: "Grok Imagine 2.0",
        capabilities: ["image"],
        aspectRatios: VENICE_GROK_IMAGINE_ASPECT_RATIOS,
      },
      {
        // No aspect-ratio constraint on Venice: explicit width/height.
        id: "z-image-turbo",
        name: "Z-Image Turbo",
        capabilities: ["image"],
        imageSizing: "dimensions",
      },
    ],
    voices: [],
  },
  {
    // dodi AI — the managed meta-provider. Selectable per category like any
    // BYOK provider, but there is no vault key: resolvers map "dodi" to a real
    // provider + a dodi-minted inference key before any adapter runs, so it
    // must never reach the factories/switches. The model list is the curated,
    // billed catalog (real upstream ids — usage reporting stays untouched);
    // "default" is a sentinel resolved against platform_config at call time.
    id: "dodi",
    name: "dodi AI",
    isManaged: true,
    supportsVoice: true,
    supportsLiveStreaming: true,
    supportsThinking: true,
    supportsImage: true,
    supportsAgentic: true,
    models: [
      {
        id: "default",
        name: "dodi default",
        capabilities: ["voice", "text", "live", "thinking", "image", "agentic"],
      },
      {
        id: "grok-voice-latest",
        name: "Grok Voice",
        capabilities: ["voice", "live"],
      },
      // Text and image run on Venice (its model ids); voice stays on xAI.
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 128_000,
      },
      {
        id: "grok-4-3",
        name: "Grok 4.3",
        capabilities: ["text", "thinking", "agentic"],
        maxOutputTokens: 32_000,
      },
      // nano-banana-3 is the image service line (dodi-com service_models);
      // Grok Imagine stays as the cheaper explicit pick: it keeps billing at
      // its last published price, which update-prices no longer refreshes.
      {
        id: "nano-banana-3",
        name: "Nano Banana 3",
        capabilities: ["image"],
      },
      {
        id: "grok-imagine-image",
        name: "Grok Imagine",
        capabilities: ["image"],
      },
    ],
    voices: [
      { id: "ara", name: "Ara" },
      { id: "eve", name: "Eve" },
      { id: "rex", name: "Rex" },
      { id: "sal", name: "Sal" },
      { id: "leo", name: "Leo" },
    ],
  },
];

/** The live registry: the built-in one, or the server catalog merged over it. */
let activeProviders: AIProviderDefinition[] = BUILT_IN_AI_PROVIDERS;

/** The providers and their models as this client offers them right now. */
export function getAIProviders(): AIProviderDefinition[] {
  return activeProviders;
}

/**
 * Swap the live registry (the catalog merge, see `applyModelCatalog`).
 * Null restores the built-in list.
 */
export function setActiveAIProviders(providers: AIProviderDefinition[] | null): void {
  activeProviders = providers ?? BUILT_IN_AI_PROVIDERS;
}

export function getProviderDefinition(
  id: AIProviderId,
): AIProviderDefinition | undefined {
  return activeProviders.find((p) => p.id === id);
}

/** One model's definition (a saved pick may name a model no longer listed: undefined). */
export function getModelDefinition(provider: AIProviderId, modelId: string): AIModel | undefined {
  return getProviderDefinition(provider)?.models.find((m) => m.id === modelId);
}

/**
 * The model a fresh pick of `provider` for `capability` seeds: the provider's
 * `defaultModels` entry when it names a listed model with that capability,
 * else the first such model ("" when there is none).
 */
export function defaultModelFor(provider: AIProviderId, capability: ModelPickerCapability): string {
  const def = getProviderDefinition(provider);
  if (!def) return "";
  const matching = def.models.filter((m) => m.capabilities.includes(capability));
  const preferred = def.defaultModels?.[capability];
  if (preferred && matching.some((m) => m.id === preferred)) return preferred;
  return matching[0]?.id ?? "";
}

/** Output cap applied to models without a registered `maxOutputTokens` (e.g.
 *  the Grok models, whose live limits are unverified). Conservative on purpose:
 *  requesting more than a model's true maximum is a 400 on Anthropic-style
 *  APIs, while 64k is comfortably above any real game bundle. */
export const FALLBACK_MODEL_OUTPUT_CAP = 64_000;

/** `max_tokens` for single-shot Anthropic text/JSON calls (memory updates,
 *  game chat). Current Claude models (Opus 5+, Sonnet 5, Fable) think by
 *  default and thinking tokens count against this cap, so a tight 4k cap could
 *  end the turn before any text. 16k leaves room while staying well inside
 *  the SDK's non-streaming timeout budget. */
export const ANTHROPIC_SIMPLE_TASK_MAX_TOKENS = 16_000;

/** Hard output-token cap for a model, for clamping agent `max_tokens`. */
export function getModelOutputCap(provider: AIProviderId, modelId: string): number {
  return getModelDefinition(provider, modelId)?.maxOutputTokens ?? FALLBACK_MODEL_OUTPUT_CAP;
}
