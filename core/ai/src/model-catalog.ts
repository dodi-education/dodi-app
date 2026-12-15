/**
 * The server-sent model catalog: lets the model lists change without an app
 * release. The platform serves platform_config `model_catalog` verbatim
 * (`GET /api/public/model-catalog`); the client parses it leniently here and
 * merges it over the built-in registry (`BUILT_IN_AI_PROVIDERS`).
 *
 * The catalog can only describe models for providers this build already has
 * adapters for: unknown providers, malformed entries and entries that
 * `require` a feature this build lacks are skipped one by one, never the
 * whole catalog, so one bad row cannot empty the pickers. A catalog of a
 * different `version` is ignored entirely (its shape may mean something else).
 */
import type {
  AIModel,
  AIProviderDefinition,
  AIProviderId,
  AIVoice,
  ModelCatalog,
  ModelCatalogModel,
  ModelCatalogProviderPatch,
  ModelPickerCapability,
} from "@dodi/types/ai";

import { BUILT_IN_AI_PROVIDERS, setActiveAIProviders } from "./providers";

/** The catalog shape this build understands. */
export const MODEL_CATALOG_VERSION = 1;

/**
 * Client features a catalog model may `require`. Add a name here when a
 * build gains an ability a model needs (e.g. "gemini-interactions-api" for a
 * new request format), so the catalog can offer that model to new builds only.
 */
export const SUPPORTED_MODEL_FEATURES: ReadonlySet<string> = new Set<string>();

const MODEL_CAPABILITIES: ReadonlySet<AIModel["capabilities"][number]> = new Set([
  "voice",
  "text",
  "live",
  "thinking",
  "image",
  "agentic",
]);

const PICKER_CAPABILITIES: ReadonlySet<ModelPickerCapability> = new Set([
  "voice",
  "thinking",
  "agentic",
  "image",
]);

const ASPECT_RATIO = /^\d{1,2}:\d{1,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isNonEmptyString) : [];
}

function parseModel(value: unknown, supportedFeatures: ReadonlySet<string>): ModelCatalogModel | null {
  if (!isRecord(value) || !isNonEmptyString(value.id) || !isNonEmptyString(value.name)) return null;

  const requires = stringList(value.requires);
  if (requires.some((feature) => !supportedFeatures.has(feature))) return null;

  const capabilities = stringList(value.capabilities).filter(
    (c): c is AIModel["capabilities"][number] =>
      MODEL_CAPABILITIES.has(c as AIModel["capabilities"][number]),
  );
  if (capabilities.length === 0) return null;

  const model: ModelCatalogModel = { id: value.id, name: value.name, capabilities };
  if (
    typeof value.maxOutputTokens === "number" &&
    Number.isInteger(value.maxOutputTokens) &&
    value.maxOutputTokens > 0
  ) {
    model.maxOutputTokens = value.maxOutputTokens;
  }
  if (value.imageSizing === "aspect_ratio" || value.imageSizing === "dimensions") {
    model.imageSizing = value.imageSizing;
  }
  const aspectRatios = stringList(value.aspectRatios).filter((r) => ASPECT_RATIO.test(r));
  if (aspectRatios.length > 0) model.aspectRatios = aspectRatios;
  return model;
}

function parseVoices(value: unknown): AIVoice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const voices = value.flatMap((v) =>
    isRecord(v) && isNonEmptyString(v.id) && isNonEmptyString(v.name) ? [{ id: v.id, name: v.name }] : [],
  );
  // An empty (or all-invalid) list would leave voice pickers with nothing.
  return voices.length > 0 ? voices : undefined;
}

function parseDefaultModels(value: unknown): Partial<Record<ModelPickerCapability, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const defaults: Partial<Record<ModelPickerCapability, string>> = {};
  for (const [capability, model] of Object.entries(value)) {
    if (PICKER_CAPABILITIES.has(capability as ModelPickerCapability) && isNonEmptyString(model)) {
      defaults[capability as ModelPickerCapability] = model;
    }
  }
  return Object.keys(defaults).length > 0 ? defaults : undefined;
}

function parseProviderPatch(
  value: unknown,
  supportedFeatures: ReadonlySet<string>,
): ModelCatalogProviderPatch | null {
  if (!isRecord(value)) return null;
  const patch: ModelCatalogProviderPatch = {};

  if (Array.isArray(value.models)) {
    const seen = new Set<string>();
    patch.models = value.models.flatMap((entry) => {
      const model = parseModel(entry, supportedFeatures);
      if (!model || seen.has(model.id)) return [];
      seen.add(model.id);
      return [model];
    });
  }
  const hidden = stringList(value.hidden);
  if (hidden.length > 0) patch.hidden = hidden;
  const defaultModels = parseDefaultModels(value.defaultModels);
  if (defaultModels) patch.defaultModels = defaultModels;
  const voices = parseVoices(value.voices);
  if (voices) patch.voices = voices;
  return patch;
}

/**
 * Parse a catalog document as this build understands it. Null when it is not
 * a catalog of `MODEL_CATALOG_VERSION`. Providers this build does not know
 * and invalid parts are dropped; the rest is kept.
 */
export function parseModelCatalog(
  value: unknown,
  supportedFeatures: ReadonlySet<string> = SUPPORTED_MODEL_FEATURES,
): ModelCatalog | null {
  if (!isRecord(value) || value.version !== MODEL_CATALOG_VERSION || !isRecord(value.providers)) {
    return null;
  }
  const known = new Set<string>(BUILT_IN_AI_PROVIDERS.map((p) => p.id));
  const providers: ModelCatalog["providers"] = {};
  for (const [id, raw] of Object.entries(value.providers)) {
    if (!known.has(id)) continue;
    const patch = parseProviderPatch(raw, supportedFeatures);
    if (patch) providers[id as AIProviderId] = patch;
  }
  return { version: MODEL_CATALOG_VERSION, providers };
}

/** Strip the catalog-only `requires` field from a model entry. */
function toModel({ requires: _requires, ...model }: ModelCatalogModel): AIModel {
  return model;
}

/**
 * The registry with a parsed catalog merged over it: per provider, the
 * catalog's models first (in its order; a built-in id is replaced), then the
 * remaining built-in models that are not hidden. Voices are replaced when the
 * catalog lists some; `defaultModels` are merged, the catalog winning.
 */
export function mergeModelCatalog(
  builtIn: AIProviderDefinition[],
  catalog: ModelCatalog,
): AIProviderDefinition[] {
  return builtIn.map((def) => {
    const patch = catalog.providers[def.id];
    if (!patch) return def;
    const remote = (patch.models ?? []).map(toModel);
    const listed = new Set(remote.map((m) => m.id));
    const hidden = new Set(patch.hidden ?? []);
    const models = [...remote, ...def.models.filter((m) => !listed.has(m.id) && !hidden.has(m.id))];
    const defaultModels = { ...def.defaultModels, ...patch.defaultModels };
    return {
      ...def,
      models,
      voices: patch.voices ?? def.voices,
      ...(Object.keys(defaultModels).length > 0 ? { defaultModels } : {}),
    };
  });
}

/**
 * Make a catalog document the live registry (`getAIProviders()` and every
 * lookup built on it). Unparseable or null ⇒ the built-in registry.
 * Returns whether a catalog was applied.
 */
export function applyModelCatalog(document: unknown): boolean {
  const catalog = document === null || document === undefined ? null : parseModelCatalog(document);
  setActiveAIProviders(catalog ? mergeModelCatalog(BUILT_IN_AI_PROVIDERS, catalog) : null);
  return catalog !== null;
}
