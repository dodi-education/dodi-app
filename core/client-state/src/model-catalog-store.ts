/**
 * The server-sent model catalog (`GET /api/public/model-catalog`, platform_config
 * `model_catalog`): model lists change without an app release. The document is
 * merged over the built-in registry by `applyModelCatalog` (@dodi/ai), which
 * every registry lookup then reads.
 *
 * - The last fetched document is cached in device preferences and applied
 *   synchronously at startup, so pickers and resolvers see it before (and
 *   without) the network.
 * - `load()` is single-flight and refreshes at most once per `REFRESH_MS`
 *   (`RETRY_MS` after a failure). It never blocks a caller longer than
 *   `LOAD_WAIT_MS`: a slow fetch keeps running and applies when it lands.
 * - No auth and no account data: the same catalog for every client.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

import { applyModelCatalog } from "@dodi/ai/model-catalog";

import type { KeyValueStorage, PlatformApi } from "./platform";

export const MODEL_CATALOG_PATH = "/api/public/model-catalog";
export const MODEL_CATALOG_CACHE_KEY = "dodi.modelCatalog";

const REFRESH_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const LOAD_WAIT_MS = 3000;

export interface ModelCatalogState {
  /** Bumps whenever the live registry changes: subscribe to re-render pickers. */
  revision: number;
  /** Whether a server catalog (fetched or cached) is applied over the built-in list. */
  isApplied: boolean;
  /** Fetch the catalog unless it is fresh; resolves within `LOAD_WAIT_MS`. */
  load: (force?: boolean) => Promise<void>;
}

export type ModelCatalogStore = StoreApi<ModelCatalogState>;

export interface ModelCatalogStoreDeps {
  api: PlatformApi;
  preferences: KeyValueStorage;
  /** Injectable clock and wait for tests. */
  now?: () => number;
  waitMs?: number;
}

function readCache(preferences: KeyValueStorage): unknown {
  try {
    const raw = preferences.getItem(MODEL_CATALOG_CACHE_KEY);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function createModelCatalogStore(deps: ModelCatalogStoreDeps): ModelCatalogStore {
  const now = deps.now ?? Date.now;
  const waitMs = deps.waitMs ?? LOAD_WAIT_MS;
  let inFlight: Promise<void> | null = null;
  /** When the next fetch is due (0 = now). */
  let nextFetchAt = 0;

  const store = createStore<ModelCatalogState>()((set, get) => {
    const apply = (document: unknown): void => {
      const isApplied = applyModelCatalog(document);
      set({ isApplied, revision: get().revision + 1 });
    };

    const fetchCatalog = async (): Promise<void> => {
      try {
        const res = await deps.api.request(MODEL_CATALOG_PATH);
        if (!res.ok) throw new Error(`model catalog ${res.status}`);
        const document = (await res.json()) as unknown;
        apply(document);
        // A null document (no catalog configured) is cached too, so a
        // catalog that was removed server-side stops applying offline.
        deps.preferences.setItem(MODEL_CATALOG_CACHE_KEY, JSON.stringify(document ?? null));
        nextFetchAt = now() + REFRESH_MS;
      } catch {
        // Offline or failing: keep what is applied (cached or built in).
        nextFetchAt = now() + RETRY_MS;
      }
    };

    return {
      revision: 0,
      isApplied: false,
      load: (force = false) => {
        if (!inFlight && (force || now() >= nextFetchAt)) {
          inFlight = fetchCatalog().finally(() => {
            inFlight = null;
          });
        }
        if (!inFlight) return Promise.resolve();
        return Promise.race([
          inFlight,
          new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
        ]);
      },
    };
  });

  const cached = readCache(deps.preferences);
  if (cached !== null) {
    store.setState({ isApplied: applyModelCatalog(cached), revision: 1 });
  }
  return store;
}
