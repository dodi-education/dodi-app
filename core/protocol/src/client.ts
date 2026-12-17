/**
 * Transport-only typed client for the Dodi platform HTTP API.
 *
 * Auth is pluggable: browsers use `cookie` (session cookie sent with the
 * request); the agent and other headless clients use `bearer` with a token
 * provider (the device challenge-response token from P7). `fetch` is injectable
 * so non-browser runtimes can supply their own.
 */
import type { StoredVaultKeys } from "@dodi/vault";

export type AuthStrategy =
  | { kind: "cookie" }
  | { kind: "bearer"; getToken: () => string | Promise<string> };

export interface DodiClientOptions {
  /** Base URL of the platform API. Empty (default) = same-origin relative paths. */
  baseUrl?: string;
  auth?: AuthStrategy;
  /** Override the fetch implementation (e.g. node/undici in the agent). */
  fetch?: typeof fetch;
}

/**
 * The npub in a vault-keys save is already bound to another account (or this
 * account is bound to a different npub). Retrying the same save cannot succeed
 * — callers must surface it, not loop.
 */
export class NpubConflictError extends Error {
  constructor() {
    super("This Nostr key is already linked to another account");
    this.name = "NpubConflictError";
  }
}

/**
 * The signed-in person is a family member other than the owner: they open the
 * family's vault with their own keys (GET /api/vault/unlock-keys), not the
 * family's blob.
 */
export class MemberVaultError extends Error {
  constructor() {
    super("Family members open the vault with their own keys");
    this.name = "MemberVaultError";
  }
}

/** The signed-in login belongs to no family (removed, or never finished joining). */
export class NoFamilyError extends Error {
  constructor() {
    super("This login is not a member of a family");
    this.name = "NoFamilyError";
  }
}

async function toError(res: Response, action: string): Promise<Error> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: string };
    if (body?.error) detail = `: ${body.error}`;
  } catch {
    // non-JSON body — ignore
  }
  return new Error(`Failed to ${action} (${res.status})${detail}`);
}

export class DodiClient {
  private readonly baseUrl: string;
  private readonly auth: AuthStrategy;
  private readonly fetchImpl: typeof fetch;
  private readonly keyOutdatedListeners: Array<() => void> = [];

  constructor(options: DodiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
    this.auth = options.auth ?? { kind: "cookie" };
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error("DodiClient: no fetch implementation available");
    // Bind to the global object: browser `fetch` brand-checks its receiver and
    // throws "Illegal invocation" if called as a method on anything else (here,
    // `this.fetchImpl(...)` would otherwise pass the client instance as `this`).
    this.fetchImpl = f.bind(globalThis);
  }

  /** Low-level request with auth applied. Exposed for endpoints not yet wrapped. */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const requestInit: RequestInit = { ...init, headers };
    if (this.auth.kind === "cookie") {
      requestInit.credentials = "include";
    } else {
      headers.set("authorization", `Bearer ${await this.auth.getToken()}`);
    }
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, requestInit);
    if (res.status === 409 && this.keyOutdatedListeners.length > 0) void this.notifyIfKeyOutdated(res.clone());
    return res;
  }

  /**
   * Listen for saves refused because a kid or persona has a newer data key
   * (made on another device): the keys need reloading before the next try.
   */
  onKeyOutdated(listener: () => void): void {
    this.keyOutdatedListeners.push(listener);
  }

  private async notifyIfKeyOutdated(res: Response): Promise<void> {
    const body = (await res.json().catch(() => null)) as { code?: string } | null;
    if (body?.code === "KEY_OUTDATED") for (const listener of this.keyOutdatedListeners) listener();
  }

  // --- Vault keys (folds the former web lib/vault-client.ts) -----------------

  async getVaultKeys(): Promise<StoredVaultKeys | null> {
    const res = await this.request("/api/vault/keys", { method: "GET" });
    if (res.status === 403) {
      const body = (await res.clone().json().catch(() => null)) as { code?: string } | null;
      if (body?.code === "MEMBER_VAULT") throw new MemberVaultError();
      if (body?.code === "NO_FAMILY") throw new NoFamilyError();
    }
    if (!res.ok) throw await toError(res, "load vault keys");
    const data = (await res.json()) as { vaultKeys: StoredVaultKeys | null };
    return data.vaultKeys ?? null;
  }

  async putVaultKeys(
    keys: StoredVaultKeys,
    opts?: { npub?: string },
  ): Promise<void> {
    const res = await this.request("/api/vault/keys", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts?.npub ? { ...keys, npub: opts.npub } : keys),
    });
    if (res.status === 409) throw new NpubConflictError();
    if (!res.ok) throw await toError(res, "save vault keys");
  }
}
