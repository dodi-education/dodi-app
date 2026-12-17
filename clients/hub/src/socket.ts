/**
 * The hub's door for the screen program: a Unix socket only the same user can
 * open, one JSON object per line.
 *
 *   → {"id": 1, "method": "pair", "params": {"code": "KPHX-4821-ABCD"}}
 *   ← {"id": 1, "result": {…}}   or   {"id": 1, "error": "not_paired"}
 *   ← {"event": "state", "state": {…}}      at once, and after every change
 */
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import path from "node:path";

import { HubError, type Hub } from "./hub";

const MAX_LINE = 100_000;

const text = (params: Record<string, unknown>, name: string): string => {
  const value = params[name];
  if (typeof value !== "string" || !value) throw new HubError("bad_request");
  return value;
};

async function call(hub: Hub, method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "state":
      return hub.getState();
    case "pair":
      return hub.pair(text(params, "code"));
    case "unpair":
      return hub.unpair();
    case "select_kid":
      return hub.selectKid(text(params, "kidId"));
    case "conversation_start":
      return hub.startConversation();
    case "conversation_round": {
      const role = params.role;
      if (role !== "kid" && role !== "dodi") throw new HubError("bad_request");
      const began = new Date(text(params, "occurredAt"));
      if (Number.isNaN(began.getTime())) throw new HubError("bad_request");
      hub.recordRound({ role, text: text(params, "text"), occurredAt: began.toISOString() });
      return {};
    }
    case "conversation_end":
      // Saving and the memory update go on by themselves.
      void hub.endConversation();
      return {};
    default:
      throw new HubError("bad_request");
  }
}

export function serveHub(hub: Hub, socketPath: string): Promise<Server> {
  const server = createServer((socket: Socket) => {
    const send = (message: unknown): void => {
      if (socket.writable) socket.write(`${JSON.stringify(message)}\n`);
    };
    const unsubscribe = hub.subscribe((state) => send({ event: "state", state }));
    send({ event: "state", state: hub.getState() });

    const handle = async (line: string): Promise<void> => {
      let id: unknown = null;
      try {
        const message = JSON.parse(line) as { id?: unknown; method?: unknown; params?: unknown };
        id = message.id ?? null;
        const params = (message.params ?? {}) as Record<string, unknown>;
        send({ id, result: await call(hub, String(message.method), params) });
      } catch (error) {
        send({ id, error: error instanceof HubError ? error.code : "bad_request" });
      }
    };

    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) void handle(line);
      if (buffer.length > MAX_LINE) socket.destroy();
    });
    socket.on("error", () => {});
    socket.on("close", unsubscribe);
  });

  mkdirSync(path.dirname(socketPath), { recursive: true });
  rmSync(socketPath, { force: true });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // Nobody else may connect, not even between creating and chmod.
    const mask = process.umask(0o177);
    server.listen(socketPath, () => {
      process.umask(mask);
      chmodSync(socketPath, 0o600);
      resolve(server);
    });
  });
}
