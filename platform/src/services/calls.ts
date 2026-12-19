/**
 * Calls between a family's clients, the platform's half: who may call whom,
 * who rings, who answered, how it ended. The audio never comes here, and the
 * call key only as a value sealed for the two ends (see the migration
 * 20261218160000_calls and @dodi/protocol/calls).
 *
 * Every change to a call is announced to both ends by triggers (`call` on
 * device_events), so nothing here notifies anyone.
 */
import { sql, type Kysely } from "kysely";

import {
  CALL_TARGET_KINDS,
  LIVE_CALL_STATUSES,
  MAX_CALL_SECONDS,
  RING_TIMEOUT_SECONDS,
  type CallErrorCode,
  type CallTarget,
  type CallView,
  type CallerKind,
} from "@dodi/protocol/calls";
import type { Database } from "@dodi/types/database";

import type { Db } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db-errors";
import { loadRtcConfig } from "@/lib/rtc-token";

export class CallError extends Error {
  constructor(readonly code: CallErrorCode) {
    super(code);
    this.name = "CallError";
  }
}

/** A device may still accept this long after its ring timed out for the caller (clock skew, a slow tap). */
const ACCEPT_GRACE_SECONDS = 5;
/** Ended calls are kept this long, for a later call log. */
const CALL_RETENTION_DAYS = 30;

const secondsBefore = (now: Date, seconds: number): string =>
  new Date(now.getTime() - seconds * 1000).toISOString();

/** Whether calls are offered: the switch (platform_config, serviceDb only) and an rtc server to send them through. */
export async function areCallsEnabled(serviceDb: Db): Promise<boolean> {
  if (!loadRtcConfig()) return false;
  const row = await serviceDb
    .selectFrom("platform_config")
    .select("value")
    .where("key", "=", "calls")
    .executeTakeFirst();
  return (row?.value as { is_enabled?: unknown } | undefined)?.is_enabled === true;
}

/** A dodi device says whether it takes calls. */
export async function setCanTakeCalls(
  db: Db,
  input: { accountId: string; clientId: string; canTakeCalls: boolean },
): Promise<void> {
  await db
    .updateTable("authorized_clients")
    .set({ can_take_calls: input.canTakeCalls })
    .where("id", "=", input.clientId)
    .where("account_id", "=", input.accountId)
    .execute();
}

/** The family's devices that can be called right now, without the one asking. */
export async function listCallTargets(
  db: Db,
  input: { accountId: string; exceptClientId: string },
  now: Date = new Date(),
): Promise<CallTarget[]> {
  const rows = await db
    .selectFrom("authorized_clients")
    .select(["id", "kind", "name"])
    .select((eb) =>
      eb
        .selectFrom("authorized_client_kids")
        .select(
          sql<string[]>`coalesce(array_agg(authorized_client_kids.kid_id::text
            order by authorized_client_kids.is_default desc, authorized_client_kids.created_at), '{}')`.as("ids"),
        )
        .whereRef("authorized_client_kids.client_id", "=", "authorized_clients.id")
        .$asScalar()
        .$notNull()
        .as("kid_ids"),
    )
    .where("account_id", "=", input.accountId)
    .where("id", "!=", input.exceptClientId)
    .where("status", "=", "active")
    .where("can_take_calls", "=", true)
    .where("kind", "in", [...CALL_TARGET_KINDS])
    .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", now.toISOString())]))
    .orderBy("created_at")
    .limit(50)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as CallTarget["kind"],
    name: row.name,
    kid_ids: row.kid_ids,
  }));
}

type Handle = Kysely<Database>;

async function toView(db: Handle, callId: string, accountId: string): Promise<CallView | null> {
  const call = await db
    .selectFrom("calls")
    .innerJoin("authorized_clients", "authorized_clients.id", "calls.caller_client_id")
    .select([
      "calls.id",
      "calls.status",
      "calls.caller_client_id",
      "calls.sealed_call_key",
      "calls.created_at",
      "calls.answered_at",
      "calls.ended_at",
      "authorized_clients.kind as caller_kind",
    ])
    .where("calls.id", "=", callId)
    .where((eb) =>
      eb.or([eb("calls.caller_account_id", "=", accountId), eb("calls.callee_account_id", "=", accountId)]),
    )
    .executeTakeFirst();
  if (!call) return null;
  const rings = await db
    .selectFrom("call_rings")
    .select("client_id")
    .where("call_id", "=", callId)
    .orderBy("created_at")
    .execute();
  return {
    id: call.id,
    status: call.status,
    caller_client_id: call.caller_client_id,
    caller_kind: call.caller_kind as CallerKind,
    callee_client_ids: rings.map((ring) => ring.client_id),
    sealed_call_key: call.sealed_call_key,
    created_at: call.created_at,
    answered_at: call.answered_at,
    ended_at: call.ended_at,
  };
}

/** End what should have ended already: unanswered rings past the timeout, calls past the longest length. */
async function endOverdue(db: Handle, now: Date, accountId: string | null, limit: number): Promise<number> {
  const overdue = await db
    .selectFrom("calls")
    .select(["id", "status"])
    .where((eb) =>
      eb.or([
        eb.and([
          eb("status", "=", "ringing"),
          eb("created_at", "<", secondsBefore(now, RING_TIMEOUT_SECONDS + ACCEPT_GRACE_SECONDS)),
        ]),
        eb.and([eb("status", "=", "answered"), eb("answered_at", "<", secondsBefore(now, MAX_CALL_SECONDS))]),
      ]),
    )
    .$if(accountId !== null, (qb) =>
      qb.where((eb) => eb.or([eb("caller_account_id", "=", accountId), eb("callee_account_id", "=", accountId)])),
    )
    .orderBy("created_at")
    .limit(limit)
    .execute();
  for (const call of overdue) {
    if (call.status === "ringing") await finish(db, call.id, "ringing", "missed", now);
    else await finish(db, call.id, "answered", "ended", now);
  }
  return overdue.length;
}

/** Close a live call: its status, the key, and every ring that is still open. Does nothing if it changed meanwhile. */
async function finish(
  db: Handle,
  callId: string,
  from: "ringing" | "answered",
  to: "declined" | "missed" | "cancelled" | "ended",
  now: Date,
): Promise<boolean> {
  const closed = await db
    .updateTable("calls")
    .set({ status: to, sealed_call_key: null, ended_at: now.toISOString() })
    .where("id", "=", callId)
    .where("status", "=", from)
    .returning("id")
    .executeTakeFirst();
  if (!closed) return false;
  await db
    .updateTable("call_rings")
    .set({ status: "stopped" })
    .where("call_id", "=", callId)
    .where("status", "in", ["ringing", "answered"])
    .execute();
  return true;
}

/**
 * Place a call from one client to one device of the same family. The key
 * comes sealed; the platform stores it for the other end and cannot open it.
 * A call the same client placed before and never ended is ended first.
 */
export async function startCall(
  db: Db,
  input: { accountId: string; callerClientId: string; calleeClientId: string; sealedCallKey: string },
  now: Date = new Date(),
): Promise<CallView> {
  const { accountId, callerClientId, calleeClientId } = input;
  if (calleeClientId === callerClientId) throw new CallError("not_reachable");
  const targets = await listCallTargets(db, { accountId, exceptClientId: callerClientId }, now);
  if (!targets.some((target) => target.id === calleeClientId)) throw new CallError("not_reachable");

  try {
    const callId = await db.transaction().execute(async (trx) => {
      await endOverdue(trx, now, accountId, 20);
      // A client places one call at a time, so a call it placed earlier and
      // never ended is one it lost (a reloaded page, a restart): end it now.
      const lost = await trx
        .selectFrom("calls")
        .select(["id", "status"])
        .where("caller_client_id", "=", callerClientId)
        .where("status", "in", [...LIVE_CALL_STATUSES])
        .execute();
      for (const call of lost) {
        if (call.status === "ringing") await finish(trx, call.id, "ringing", "cancelled", now);
        else await finish(trx, call.id, "answered", "ended", now);
      }
      // In a call already: the caller is busy (it is being called), the callee not reachable.
      const live = await trx
        .selectFrom("calls")
        .leftJoin("call_rings", (join) =>
          join.onRef("call_rings.call_id", "=", "calls.id").on("call_rings.status", "in", ["ringing", "answered"]),
        )
        .select(["calls.caller_client_id", "call_rings.client_id as ringing_client_id"])
        .where("calls.status", "in", [...LIVE_CALL_STATUSES])
        .where((eb) =>
          eb.or([
            eb("calls.caller_client_id", "in", [callerClientId, calleeClientId]),
            eb("call_rings.client_id", "in", [callerClientId, calleeClientId]),
          ]),
        )
        .execute();
      const isIn = (clientId: string): boolean =>
        live.some((row) => row.caller_client_id === clientId || row.ringing_client_id === clientId);
      if (isIn(callerClientId)) throw new CallError("busy");
      if (isIn(calleeClientId)) throw new CallError("not_reachable");

      const call = await trx
        .insertInto("calls")
        .values({
          caller_account_id: accountId,
          callee_account_id: accountId,
          caller_client_id: callerClientId,
          sealed_call_key: input.sealedCallKey,
          created_at: now.toISOString(),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("call_rings")
        .values({ call_id: call.id, account_id: accountId, client_id: calleeClientId })
        .execute();
      return call.id;
    });
    return (await toView(db, callId, accountId))!;
  } catch (error) {
    // Two calls at the same moment: the indexes let one through.
    if (isUniqueViolation(error, "calls_one_live_per_caller_key")) throw new CallError("busy");
    if (isUniqueViolation(error, "call_rings_one_live_per_client_key")) throw new CallError("not_reachable");
    throw error;
  }
}

/** A called device takes the call. Only a call that still rings there can be taken. */
export async function acceptCall(
  db: Db,
  input: { accountId: string; callId: string; clientId: string },
  now: Date = new Date(),
): Promise<CallView> {
  await db.transaction().execute(async (trx) => {
    const ring = await trx
      .updateTable("call_rings")
      .set({ status: "answered" })
      .where("call_id", "=", input.callId)
      .where("client_id", "=", input.clientId)
      .where("account_id", "=", input.accountId)
      .where("status", "=", "ringing")
      .returning("id")
      .executeTakeFirst();
    // An UPDATE that matches nothing is no error: someone was faster, or the call is over.
    if (!ring) throw new CallError("not_ringing");
    const call = await trx
      .updateTable("calls")
      .set({ status: "answered", answered_at: now.toISOString(), answered_by_client_id: input.clientId })
      .where("id", "=", input.callId)
      .where("status", "=", "ringing")
      .where("created_at", ">=", secondsBefore(now, RING_TIMEOUT_SECONDS + ACCEPT_GRACE_SECONDS))
      .returning("id")
      .executeTakeFirst();
    if (!call) throw new CallError("not_ringing");
    await trx
      .updateTable("call_rings")
      .set({ status: "stopped" })
      .where("call_id", "=", input.callId)
      .where("id", "!=", ring.id)
      .where("status", "=", "ringing")
      .execute();
  });
  return (await toView(db, input.callId, input.accountId))!;
}

/** A called device does not take the call. The call is declined once no device rings for it any more. */
export async function declineCall(
  db: Db,
  input: { accountId: string; callId: string; clientId: string; reason?: "declined" | "unavailable" },
  now: Date = new Date(),
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const ring = await trx
      .updateTable("call_rings")
      .set({ status: input.reason ?? "declined" })
      .where("call_id", "=", input.callId)
      .where("client_id", "=", input.clientId)
      .where("account_id", "=", input.accountId)
      .where("status", "=", "ringing")
      .returning("id")
      .executeTakeFirst();
    if (!ring) return; // Declining what no longer rings changes nothing.
    const stillRinging = await trx
      .selectFrom("call_rings")
      .select("id")
      .where("call_id", "=", input.callId)
      .where("status", "=", "ringing")
      .executeTakeFirst();
    if (!stillRinging) await finish(trx, input.callId, "ringing", "declined", now);
  });
}

/**
 * One end is done with the call. Before an answer: the caller cancels, a
 * called device declines. Afterwards: either end hangs up. A call that is
 * over already stays as it is.
 */
export async function endCall(
  db: Db,
  input: { accountId: string; callId: string; clientId: string },
  now: Date = new Date(),
): Promise<void> {
  const call = await db
    .selectFrom("calls")
    .select(["id", "status", "caller_client_id", "answered_by_client_id"])
    .where("id", "=", input.callId)
    .where((eb) =>
      eb.or([eb("caller_account_id", "=", input.accountId), eb("callee_account_id", "=", input.accountId)]),
    )
    .executeTakeFirst();
  if (!call) throw new CallError("not_found");
  const isCaller = call.caller_client_id === input.clientId;
  if (call.status === "ringing") {
    if (isCaller) {
      await db.transaction().execute((trx) => finish(trx, call.id, "ringing", "cancelled", now));
    } else {
      await declineCall(db, input, now);
    }
    return;
  }
  if (call.status === "answered") {
    if (!isCaller && call.answered_by_client_id !== input.clientId) throw new CallError("not_found");
    await db.transaction().execute((trx) => finish(trx, call.id, "answered", "ended", now));
  }
}

/** A call as one of its ends sees it. Others get nothing, also within the family. */
export async function getCall(
  db: Db,
  input: { accountId: string; callId: string; clientId: string },
): Promise<CallView | null> {
  const view = await toView(db, input.callId, input.accountId);
  if (!view) return null;
  const isEnd = view.caller_client_id === input.clientId || view.callee_client_ids.includes(input.clientId);
  return isEnd ? view : null;
}

/**
 * The live call this client placed, or is asked to ring for, or took. A ring
 * past its timeout no longer counts, whether or not the sweeper has run.
 */
export async function getCurrentCall(
  db: Db,
  input: { accountId: string; clientId: string },
  now: Date = new Date(),
): Promise<CallView | null> {
  const row = await db
    .selectFrom("calls")
    .select("calls.id")
    .where((eb) =>
      eb.or([
        eb.and([
          eb("calls.status", "=", "ringing"),
          eb("calls.created_at", ">=", secondsBefore(now, RING_TIMEOUT_SECONDS + ACCEPT_GRACE_SECONDS)),
        ]),
        eb("calls.status", "=", "answered"),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb("calls.caller_client_id", "=", input.clientId),
        eb.exists(
          eb
            .selectFrom("call_rings")
            .select("call_rings.id")
            .whereRef("call_rings.call_id", "=", "calls.id")
            .where("call_rings.client_id", "=", input.clientId)
            .where("call_rings.status", "in", ["ringing", "answered"]),
        ),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb("calls.caller_account_id", "=", input.accountId),
        eb("calls.callee_account_id", "=", input.accountId),
      ]),
    )
    .orderBy("calls.created_at", "desc")
    .executeTakeFirst();
  return row ? toView(db, row.id, input.accountId) : null;
}

export interface ExpireCallsResult {
  /** Rings nobody answered, and calls that ran too long. */
  ended: number;
  /** Old records removed. */
  deleted: number;
}

/**
 * The sweeper (GET /api/internal/jobs/expire-calls): ends what is overdue in
 * every family and removes old records. Service-role and not bound to one
 * account, so every query is capped.
 */
export async function expireCalls(serviceDb: Db, now: Date = new Date(), limit = 500): Promise<ExpireCallsResult> {
  const ended = await serviceDb.transaction().execute((trx) => endOverdue(trx, now, null, limit));
  const old = await serviceDb
    .selectFrom("calls")
    .select("id")
    .where("status", "not in", [...LIVE_CALL_STATUSES])
    .where("created_at", "<", secondsBefore(now, CALL_RETENTION_DAYS * 24 * 3600))
    .limit(limit)
    .execute();
  if (old.length > 0) {
    await serviceDb
      .deleteFrom("calls")
      .where(
        "id",
        "in",
        old.map((call) => call.id),
      )
      .execute();
  }
  return { ended, deleted: old.length };
}
