/**
 * The platform's live channel (docs/device-protocol.md, "Live channel"): hears
 * about changes at once. While it is down, every attempt to reconnect doubles
 * as the fallback check-in.
 */
import type { DodiClient } from "@dodi/protocol/client";

const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;
/** The platform sends a sign of life every 30 seconds. */
const SILENCE_MS = 90_000;

export type ChannelEvent = "ready" | "context_changed" | "unpaired" | "lost";

export interface LiveChannel {
  stop(): void;
}

/** Split a server-sent event stream into event names. */
export function createEventParser(onEvent: (name: string) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      for (const line of block.split("\n")) if (line.startsWith("event:")) onEvent(line.slice(6).trim());
    }
  };
}

export function openLiveChannel(
  client: Pick<DodiClient, "request">,
  onEvent: (event: ChannelEvent) => void,
  options: { silenceMs?: number; firstRetryMs?: number } = {},
): LiveChannel {
  const silenceMs = options.silenceMs ?? SILENCE_MS;
  const firstRetryMs = options.firstRetryMs ?? FIRST_RETRY_MS;
  let isStopped = false;
  let current: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = firstRetryMs;

  async function connect(): Promise<void> {
    const abort = new AbortController();
    current = abort;
    let silence = setTimeout(() => abort.abort(), silenceMs);
    let isReady = false;
    try {
      const res = await client.request("/api/authorized-clients/self/events", { signal: abort.signal });
      if (!res.ok || !res.body) throw new Error(`events failed (${res.status})`);
      const parse = createEventParser((name) => {
        if (isStopped) return;
        if (name === "ready") {
          isReady = true;
          retryMs = firstRetryMs;
        }
        if (name === "ready" || name === "context_changed" || name === "unpaired") onEvent(name);
      });
      const decoder = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(silence);
        silence = setTimeout(() => abort.abort(), silenceMs);
        parse(decoder.decode(chunk, { stream: true }));
      }
    } catch {
      // No network, the platform restarted, or it went quiet: all the same here.
    } finally {
      clearTimeout(silence);
    }
    if (isStopped) return;
    if (isReady) onEvent("lost");
    retryTimer = setTimeout(() => void connect(), retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  }

  void connect();
  return {
    stop() {
      isStopped = true;
      current?.abort();
      if (retryTimer) clearTimeout(retryTimer);
    },
  };
}
