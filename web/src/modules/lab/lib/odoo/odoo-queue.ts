import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { isOdooConfigured } from "@/modules/lab/lib/odoo/odoo-config";

/**
 * Queues lab records for Odoo, inside the transaction that changes them, so a
 * change and its place in the queue commit together or not at all. The sync
 * worker (odoo-sync-worker.ts) sends each record as it stands when its turn
 * comes. One row per record: queued again, it is sent once, now.
 *
 * Nothing is queued while the sync is not configured: a queue nobody empties
 * would only grow. "Send everything again" (enqueueAll) catches up after.
 */

type Db = Prisma.TransactionClient | typeof prisma;

type Action = "upsert" | "delete";

/**
 * A record without a lab code is not sent: Odoo knows records by their code,
 * and one is given only when the Sample ID is filled in (lab-code-assign.ts),
 * which queues the record again.
 */
async function enqueue(db: Db, all: readonly { id: string; labCode: string | null }[], action: Action): Promise<void> {
  const rows = all.filter((row): row is { id: string; labCode: string } => row.labCode !== null);
  if (rows.length === 0 || !isOdooConfigured()) return;
  const now = new Date();
  // One statement for the lot: a paste of thousands of rows queues them in one round trip.
  const values = rows.map((row) => [row.id, row.labCode, action, now, 0, now]);
  await db.$executeRawUnsafe(
    `INSERT INTO lab_odoo_sync_queue (lab_record_id, lab_code, action, enqueued_at, attempts, next_attempt_at)
     VALUES ${values.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}
     ON DUPLICATE KEY UPDATE lab_code = VALUES(lab_code), action = VALUES(action), enqueued_at = VALUES(enqueued_at),
       attempts = 0, next_attempt_at = VALUES(next_attempt_at), last_error = NULL`,
    ...values.flat()
  );
}

/** Queues records to be sent as they are now. */
export async function enqueueOdooSync(db: Db, labRecordIds: readonly string[]): Promise<void> {
  if (labRecordIds.length === 0 || !isOdooConfigured()) return;
  const records = await db.labRecord.findMany({
    where: { id: { in: [...new Set(labRecordIds)] } },
    select: { id: true, labCode: true },
  });
  await enqueue(db, records, "upsert");
}

/** Queues the records of samples -- each sample's own and its sub-samples' -- after a change to the sample itself. */
export async function enqueueOdooSyncForSamples(db: Db, sampleIds: readonly string[]): Promise<void> {
  if (sampleIds.length === 0 || !isOdooConfigured()) return;
  const records = await db.labRecord.findMany({
    where: { OR: [{ sampleId: { in: [...sampleIds] } }, { parent: { sampleId: { in: [...sampleIds] } } }] },
    select: { id: true, labCode: true },
  });
  await enqueue(db, records, "upsert");
}

/** Queues records about to be deleted for good, read before they go: removed from Odoo too. */
export async function enqueueOdooDelete(db: Db, rows: readonly { id: string; labCode: string | null }[]): Promise<void> {
  await enqueue(db, rows, "delete");
}

/** Queues every lab record: the first sync, or a catch-up after it was switched off. Returns how many. */
export async function enqueueAllForOdoo(batchSize = 2_000): Promise<number> {
  if (!isOdooConfigured()) return 0;
  let total = 0;
  let cursor: string | undefined;
  for (;;) {
    const records = await prisma.labRecord.findMany({
      select: { id: true, labCode: true },
      orderBy: { id: "asc" },
      take: batchSize,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (records.length === 0) return total;
    await enqueue(prisma, records, "upsert");
    total += records.length;
    cursor = records[records.length - 1].id;
  }
}
