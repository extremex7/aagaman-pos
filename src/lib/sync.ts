/**
 * Offline-first syncing.
 *
 * Every change is applied on this iPad straight away (and dockets print over the local network),
 * then written to an "outbox" that is saved on the iPad. The outbox is sent to the database in order
 * whenever the internet is available, so nothing is lost if the connection drops or the app restarts.
 *
 * This file has no React or Supabase imports so the logic can be tested on its own.
 */

export type OpBody =
  | { kind: 'insert'; table: string; row: Record<string, unknown> }
  | { kind: 'update'; table: string; key: string; value: string | number; changes: Record<string, unknown> }
  | { kind: 'upsert'; table: string; row: Record<string, unknown>; onConflict?: string }
  | { kind: 'delete'; table: string; key: string; value: string | number }
  | { kind: 'rpc'; fn: string; args: Record<string, unknown> };

export type Op = OpBody & { id: string; at: string; tries: number; error?: string };

/** What happened when one change was sent. 'retry' = no internet / signed out: keep it and try later. */
export type RunResult = { ok: true } | { ok: false; retry: true; error: string } | { ok: false; retry: false; error: string };

type ErrLike = { message?: string; code?: string; status?: number } | null | undefined;

/** True when the error means "couldn't reach the server" rather than "the server said no". */
export function isNetworkError(e: ErrLike, status?: number): boolean {
  if (!e) return false;
  if (status === 0) return true;
  return /network|fetch|timed? ?out|abort|offline|socket|ECONN|ENOTFOUND|connection/i.test(e.message ?? '');
}

/** Signed-out / expired token: the change is fine, it just needs a fresh sign-in, so keep it. */
export function isAuthError(e: ErrLike, status?: number): boolean {
  if (!e) return false;
  if (status === 401 || status === 403) return true;
  return e.code === 'PGRST301' || e.code === 'PGRST303' || /jwt|not authenticated|invalid claim/i.test(e.message ?? '');
}

/** Postgres "already exists": an insert that reached the server before the connection dropped. */
export const isDuplicate = (e: ErrLike) => e?.code === '23505';

export function classify(e: ErrLike, status?: number): RunResult {
  if (!e) return { ok: true };
  const error = e.message || 'Unknown error';
  if (isNetworkError(e, status) || isAuthError(e, status)) return { ok: false, retry: true, error };
  return { ok: false, retry: false, error };
}

/** A change that keeps failing for a reason other than the connection is set aside after this many tries. */
export const MAX_TRIES = 5;

let seq = 0;
export function makeOp(body: OpBody, now = new Date()): Op {
  seq = (seq + 1) % 1e6;
  return { ...body, id: `${now.getTime().toString(36)}-${seq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at: now.toISOString(), tries: 0 };
}

/**
 * Re-apply this iPad's unsent changes on top of a row that came from the database,
 * so a live update from another iPad doesn't briefly undo something we haven't sent yet.
 */
export function withPending<T extends Record<string, unknown>>(row: T, table: string, key: string, ops: Op[]): T {
  let out = row;
  for (const op of ops) {
    if (op.kind === 'update' && op.table === table && op.key === key && op.value === row[key]) out = { ...out, ...op.changes };
  }
  return out;
}

/** Ids of rows inserted on this iPad that haven't reached the database yet. */
export function pendingInsertIds(ops: Op[], table: string, key = 'id'): Set<string> {
  const ids = new Set<string>();
  for (const op of ops) if (op.kind === 'insert' && op.table === table && op.row[key] != null) ids.add(String(op.row[key]));
  return ids;
}

/**
 * Send queued changes in order. Stops at the first connection problem (so later changes never jump
 * ahead of earlier ones). A change the server keeps rejecting is moved to `failed` after MAX_TRIES.
 */
export async function flushOps(
  ops: Op[],
  run: (op: Op) => Promise<RunResult>,
): Promise<{ remaining: Op[]; failed: Op[]; sent: number; offline: boolean; lastError?: string }> {
  const remaining = [...ops];
  const failed: Op[] = [];
  let sent = 0;
  while (remaining.length) {
    const op = remaining[0];
    let r: RunResult;
    try {
      r = await run(op);
    } catch (e) {
      r = { ok: false, retry: true, error: (e as Error)?.message ?? 'Network error' };
    }
    if (r.ok) {
      remaining.shift();
      sent++;
      continue;
    }
    if (r.retry) return { remaining, failed, sent, offline: true, lastError: r.error };
    const tries = op.tries + 1;
    if (tries >= MAX_TRIES) {
      remaining.shift();
      failed.push({ ...op, tries, error: r.error });
    } else {
      remaining[0] = { ...op, tries, error: r.error };
      return { remaining, failed, sent, offline: false, lastError: r.error };
    }
  }
  return { remaining, failed, sent, offline: false };
}

/**
 * Order numbers handed out in advance by the database, so orders taken offline still get a real number.
 * Falls back to a local number (90000+) only if the pool runs dry while offline.
 */
export function takeOrderNo(pool: number[], fallbackCounter: number): { no: number; pool: number[]; fallbackCounter: number } {
  if (pool.length) return { no: pool[0], pool: pool.slice(1), fallbackCounter };
  return { no: 90000 + fallbackCounter, pool, fallbackCounter: fallbackCounter + 1 };
}

export const POOL_TARGET = 40;
export const POOL_REFILL_BELOW = 20;
