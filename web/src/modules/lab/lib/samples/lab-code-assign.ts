import "server-only";

import { Prisma } from "@prisma/client";
import { formatLabCode } from "@/modules/lab/lib/samples/lab-code";
import { getShiftDate } from "@/modules/lab/lib/stages/shift-date";
import { subKey } from "@/modules/lab/lib/samples/sample-ident";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";

/** The lab_allocation_locks row that serialises code allocation, across processes too. */
const CODE_LOCK = "sample-codes";

/**
 * Takes the row lock every allocation of a barcode or lab code runs under,
 * held until the transaction commits. Both sequences are "read the highest,
 * add one": without it two allocations read the same highest and collide.
 */
export async function lockCodeAllocation(tx: Prisma.TransactionClient): Promise<void> {
  const locked = await tx.$queryRaw<{ name: string }[]>`
    SELECT name FROM lab_allocation_locks WHERE name = ${CODE_LOCK} FOR UPDATE`;
  if (locked.length === 0) {
    throw new Error(`lab_allocation_locks has no "${CODE_LOCK}" row; run the migrations.`);
  }
}

/**
 * Gives a lab code to those of these records that now have a Sample ID but no
 * code yet. Called by every write that can fill a Sample ID in, after it.
 *
 * The code is numbered in the shift day it is given, and the record's shift
 * day moves to that day with it: until now it only said when the barcode was
 * made. A code once given stays, even if the Sample ID is cleared again.
 *
 * Returns the ids that were given one.
 */
export async function assignLabCodes(
  tx: Prisma.TransactionClient,
  recordIds: readonly string[],
  userId: string
): Promise<string[]> {
  if (recordIds.length === 0) return [];
  const where = { id: { in: [...new Set(recordIds)] }, parentId: null, labCode: null, sampleIdent: { not: null } };
  // Most writes touch records that already have a code: no lock for those.
  if ((await tx.labRecord.count({ where })) === 0) return [];

  await lockCodeAllocation(tx);
  // Read again under the lock: another save may have given these a code meanwhile.
  const records = await tx.labRecord.findMany({
    where,
    select: { id: true, subs: { select: { id: true, subCode: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (records.length === 0) return [];

  const shiftDate = getShiftDate();
  // A locking read, not allocateLabCodes' plain one: this transaction has
  // read before it took the lock, and under REPEATABLE READ a plain read
  // would still see the snapshot from then -- without the codes given by
  // whoever held the lock meanwhile.
  const [{ last }] = await tx.$queryRaw<{ last: number | null }[]>`
    SELECT MAX(sequence) AS last FROM lab_records WHERE shift_date = ${shiftDate} FOR UPDATE`;
  const codes = records.map((_, index) => {
    const sequence = Number(last ?? 0) + index + 1;
    return { sequence, labCode: formatLabCode(shiftDate, sequence) };
  });
  for (const [index, record] of records.entries()) {
    const { labCode, sequence } = codes[index];
    await tx.labRecord.update({ where: { id: record.id }, data: { labCode, sequence, shiftDate } });
    // A sub's code is its parent's with the sub code; a parent without a
    // Sample ID has none, but the rule is kept whatever happened before.
    for (const sub of record.subs) {
      await tx.labRecord.update({ where: { id: sub.id }, data: { labCode: subKey(labCode, sub.subCode), shiftDate } });
    }
  }
  await tx.labRecordAudit.createMany({
    data: records.map((record, index) => ({
      labRecordId: record.id,
      changedById: userId,
      changes: { labCode: { from: null, to: codes[index].labCode } } as Prisma.InputJsonObject,
      reason: "Lab code assigned",
    })),
  });
  await enqueueOdooSync(tx, records.flatMap((record) => [record.id, ...record.subs.map((sub) => sub.id)]));
  return records.map((record) => record.id);
}
