import { serviceDb } from "@/lib/db";
import { deviceEventHub, deviceEventStream } from "@/lib/device-events";
import { requireAuth } from "@/lib/resolve-auth";
import { getActiveDeviceClient } from "@/services/authorized-clients";

export const dynamic = "force-dynamic";

/**
 * A dodi device's live channel (server-sent events): `ready`, then
 * `context_changed` (load the context again), `call` (read GET
 * /api/calls/current) and `unpaired` (forget the family). Events carry no
 * content. Closed after an hour; the device
 * reconnects, and asks for the context once when it does.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAuth(request, { device: "any" });
  if (auth instanceof Response) return auth;
  const { accountId, deviceId } = auth;
  if (auth.via === "user" || auth.via === "agent" || !deviceId) {
    return Response.json({ error: "Only a dodi device has events" }, { status: 400 });
  }
  const kind = auth.via;
  const load = () => getActiveDeviceClient(serviceDb, accountId, deviceId, kind);
  const client = await load();
  if (!client) return Response.json({ error: "This device was removed", code: "DEVICE_UNPAIRED" }, { status: 401 });

  const stream = deviceEventStream(
    deviceEventHub(),
    { accountId, clientId: client.id, kidIds: client.kid_ids },
    { signal: request.signal, loadKidIds: async () => (await load())?.kid_ids ?? null },
  );
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      // no-transform: Next and Caddy would compress it, and compressing holds
      // events back until enough has come together.
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
