import "server-only";
import { prisma } from "@/core/lib/prisma";
import { ODOO_MODEL, odooConfig } from "@/modules/lab/lib/odoo/odoo-config";
import { odooClient, OdooError, type OdooClient } from "@/modules/lab/lib/odoo/odoo-client";
import { ODOO_RECORD_SELECT, toOdooRow } from "@/modules/lab/lib/odoo/odoo-payload";

/**
 * Empties the Odoo queue (odoo-queue.ts) a moment after each change: every
 * couple of seconds it claims the rows that are due, sends their records as
 * they stand now in one call, and removes the rows Odoo took. A row changed
 * again while it was being sent stays for the next round; one that failed
 * waits longer each time, up to ten minutes, and is never dropped.
 *
 * Started once per server process (instrumentation.ts). Rows are claimed for a
 * minute before they are sent, so a second process never sends them too.
 */

export const SYNC_INTERVAL_MS = 2_000;
const BATCH = 100;
const CLAIM_MS = 60_000;
const MAX_BACKOFF_MS = 10 * 60_000;

/** How long a row waits after its nth failure: 5 s, 10 s, 20 s … up to ten minutes. */
export const backoffMs = (attempts: number) => Math.min(5_000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);

interface Claimed {
  labRecordId: string;
  action: string;
  enqueuedAt: Date;
  attempts: number;
}

/**
 * What this process last did, for the status panel. On globalThis: the worker
 * (started from instrumentation) and the status route are bundled apart, and
 * would each hold a copy of a plain module variable.
 */
const shared = globalThis as unknown as {
  ataraOdooSync?: boolean;
  ataraOdooSyncState?: { lastSentAt: Date | null; lastError: string | null };
};
export const syncState = (shared.ataraOdooSyncState ??= { lastSentAt: null, lastError: null });

async function claim(now: Date): Promise<{ rows: Claimed[]; until: Date }> {
  const free = { OR: [{ claimedUntil: null }, { claimedUntil: { lt: now } }] };
  const due = await prisma.odooSyncQueue.findMany({
    where: { nextAttemptAt: { lte: now }, ...free },
    orderBy: { nextAttemptAt: "asc" },
    take: BATCH,
    select: { labRecordId: true },
  });
  // A moment of its own, to the millisecond, marks the rows this round holds.
  const until = new Date(now.getTime() + CLAIM_MS + Math.floor(Math.random() * 1_000));
  if (due.length === 0) return { rows: [], until };
  await prisma.odooSyncQueue.updateMany({
    where: { labRecordId: { in: due.map((row) => row.labRecordId) }, ...free },
    data: { claimedUntil: until },
  });
  const rows = await prisma.odooSyncQueue.findMany({
    where: { claimedUntil: until },
    select: { labRecordId: true, action: true, enqueuedAt: true, attempts: true },
  });
  return { rows, until };
}

/** Sends one group of rows: the upserts as their records are now, the deletes by id. A record gone since is deleted. */
async function send(client: OdooClient, rows: readonly Claimed[]): Promise<void> {
  const upsertIds = rows.filter((row) => row.action === "upsert").map((row) => row.labRecordId);
  const records = await prisma.labRecord.findMany({ where: { id: { in: upsertIds } }, select: ODOO_RECORD_SELECT });
  const found = new Set(records.map((record) => record.id));
  const deleteIds = rows.filter((row) => row.action === "delete" || !found.has(row.labRecordId)).map((row) => row.labRecordId);
  if (records.length > 0) await client.call(ODOO_MODEL, "atara_upsert", [records.map(toOdooRow)]);
  if (deleteIds.length > 0) await client.call(ODOO_MODEL, "atara_unlink", [deleteIds]);
}

/** Done: removed, unless it was queued again while being sent -- then released for the next round. */
async function settle(rows: readonly Claimed[], until: Date): Promise<void> {
  await prisma.odooSyncQueue.deleteMany({
    where: { OR: rows.map((row) => ({ labRecordId: row.labRecordId, enqueuedAt: row.enqueuedAt })) },
  });
  await prisma.odooSyncQueue.updateMany({
    where: { labRecordId: { in: rows.map((row) => row.labRecordId) }, claimedUntil: until },
    data: { claimedUntil: null },
  });
}

async function fail(rows: readonly Claimed[], until: Date, error: unknown, now: Date): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
  for (const row of rows) {
    await prisma.odooSyncQueue.updateMany({
      where: { labRecordId: row.labRecordId, claimedUntil: until },
      data: {
        attempts: row.attempts + 1,
        claimedUntil: null,
        lastError: message,
        nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts + 1)),
      },
    });
  }
}

/**
 * One round. When Odoo refuses a batch (rather than being out of reach), its
 * rows are sent one by one, so one record Odoo will not take holds up none of
 * the others. Returns how many rows were sent and how many failed.
 */
export async function syncOnce(client: OdooClient, now = new Date()): Promise<{ sent: number; failed: number }> {
  const { rows, until } = await claim(now);
  if (rows.length === 0) return { sent: 0, failed: 0 };
  try {
    await send(client, rows);
    await settle(rows, until);
    syncState.lastSentAt = new Date();
    return { sent: rows.length, failed: 0 };
  } catch (error) {
    if (!(error instanceof OdooError && error.kind === "server") || rows.length === 1) {
      await fail(rows, until, error, now);
      syncState.lastError = error instanceof Error ? error.message : String(error);
      return { sent: 0, failed: rows.length };
    }
  }
  let sent = 0;
  for (const row of rows) {
    try {
      await send(client, [row]);
      await settle([row], until);
      sent += 1;
    } catch (error) {
      await fail([row], until, error, now);
      syncState.lastError = error instanceof Error ? error.message : String(error);
    }
  }
  if (sent > 0) syncState.lastSentAt = new Date();
  return { sent, failed: rows.length - sent };
}

/** Starts the worker for this process, once, when Odoo is configured. */
export function startOdooSync(): void {
  const config = odooConfig();
  if (!config || shared.ataraOdooSync) return;
  shared.ataraOdooSync = true;
  const client = odooClient(config);
  const tick = async () => {
    try {
      // A full batch means more is waiting: go again at once.
      const { sent, failed } = await syncOnce(client);
      if (sent + failed >= BATCH) return void setTimeout(tick, 0);
    } catch (error) {
      console.error("[odoo-sync]", error);
    }
    setTimeout(tick, SYNC_INTERVAL_MS);
  };
  setTimeout(tick, SYNC_INTERVAL_MS);
  console.info(`[odoo-sync] sending lab records to ${config.url} (${config.db})`);
}
