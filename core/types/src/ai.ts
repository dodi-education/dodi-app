// "dodi" is the managed dodi AI meta-provider: selectable in config like any
// provider, but resolvers map it to a real provider + a dodi-minted key before
// any adapter runs (see clients/web resolve-dodi-ai). It never has a vault key.
export type AIProviderId = "gemini" | "openai" | "anthropic" | "xai" | "venice" | "dodi";

export interface AIProviderDefinition {
  id: AIProviderId;
  name: string;
  supportsVoice: boolean;
  supportsLiveStreaming: boolean;
  supportsThinking: boolean;
  supportsImage: boolean;
  // Can drive the game-coding agent's tool-use loop (runGameAgent). Today only
  // Anthropic; the Game generation picker filters providers on this flag.
  supportsAgentic: boolean;
  /** Managed by dodi (keys minted server-side, no BYOK key entry). */
  isManaged?: boolean;
  models: AIModel[];
  voices: AIVoice[];
  /**
   * The model a fresh pick seeds per picker capability. Unset (or naming a
   * model not in `models`) ⇒ the first model with that capability.
   */
  defaultModels?: Partial<Record<ModelPickerCapability, string>>;
}

/** What a model picker filters on (Voice / Thinking / Game generation / Image). */
export type ModelPickerCapability = "voice" | "thinking" | "agentic" | "image";

/**
 * The model sentinel stored in `AccountModelConfig` when a dodi AI category
 * follows dodi's recommendation: resolved against the platform_config
 * `dodi_ai_defaults` row at call time, so improving a default upgrades every
 * non-customized account without touching user configs.
 */
export const DODI_DEFAULT_MODEL = "default";

/** One category's platform-configured dodi AI default (platform_config `dodi_ai_defaults`). */
export interface DodiAICategoryDefault {
  provider: Exclude<AIProviderId, "dodi">;
  model: string;
  voice?: string;
}

export interface DodiAIDefaults {
  voice: DodiAICategoryDefault;
  thinking: DodiAICategoryDefault;
  game: DodiAICategoryDefault;
  image: DodiAICategoryDefault;
}

export interface AIModel {
  id: string;
  name: string;
  capabilities: ("voice" | "text" | "live" | "thinking" | "image" | "agentic")[];
  /** Hard output-token cap the provider enforces for this model. Used to clamp
   *  agent `max_tokens` (asking above the cap is a 400 on Anthropic). Unset ⇒
   *  callers apply a conservative fallback (see `getModelOutputCap`). */
  maxOutputTokens?: number;
  /**
   * Image models: how the adapter requests a size. "aspect_ratio" (the
   * default) snaps the wanted ratio to `aspectRatios`; "dimensions" sends an
   * explicit width/height. Read by the Venice adapter.
   */
  imageSizing?: "aspect_ratio" | "dimensions";
  /** Aspect ratios an "aspect_ratio" image model accepts ("3:4", …). */
  aspectRatios?: string[];
}

export interface AIVoice {
  id: string;
  name: string;
}

/**
 * The server-sent model catalog (`GET /api/public/model-catalog`, from
 * platform_config `model_catalog`): changes the model lists without an app
 * release. It only patches providers the client already has adapters for.
 */
export interface ModelCatalog {
  version: number;
  providers: Partial<Record<AIProviderId, ModelCatalogProviderPatch>>;
}

export interface ModelCatalogProviderPatch {
  /**
   * Listed first, in this order. An entry whose id is built in replaces the
   * built-in one; the remaining built-in models follow.
   */
  models?: ModelCatalogModel[];
  /** Built-in model ids to drop from the pickers (a saved pick still runs). */
  hidden?: string[];
  /** Seed per picker capability (see `AIProviderDefinition.defaultModels`). */
  defaultModels?: Partial<Record<ModelPickerCapability, string>>;
  /** Replaces the provider's voice list (first = the seed). */
  voices?: AIVoice[];
}

export interface ModelCatalogModel extends AIModel {
  /**
   * Client features the model needs (e.g. a new request format). A client
   * that lacks any of them skips the entry, so older builds never offer a
   * model they cannot call.
   */
  requires?: string[];
}

// Shape stored in accounts.encrypted_api_keys (JSONB)
// Each provider's key is individually encrypted
export interface StoredAPIKeys {
  [providerId: string]: {
    iv: string;
    ciphertext: string;
    tag: string;
    keyPreview: string;
    addedAt: string;
  };
}

// Shape stored in accounts.model_config (JSONB)
export interface AccountModelConfig {
  // Voice is all-or-nothing: either all three are set or none (an account on
  // a voiceless provider such as Venice has no voice; the companion then
  // can't start a voice session).
  voiceProvider?: AIProviderId;
  voiceModel?: string;
  voiceName?: string;
  thinkingProvider?: AIProviderId;
  thinkingModel?: string;
  // Game generation (creation/editing, success-definition mapping). Runs the
  // Anthropic tool-use agent, so this must be an agentic (tool-use) provider.
  gameProvider?: AIProviderId;
  gameModel?: string;
  imageProvider?: AIProviderId;
  imageModel?: string;
}

// What the GET /api/ai/providers endpoint returns (no actual keys)
export interface ConfiguredProvider {
  id: AIProviderId;
  name: string;
  addedAt: string;
  keyPreview: string;
}
