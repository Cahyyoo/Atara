import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { ApiError } from "@/core/lib/http/api-response";
import { FINAL_REPORT_STAGE_KEY, RESULTS_LOCKED_STAGE_KEYS } from "@/modules/lab/lib/stages/stages";

/**
 * A sample in REPORT is reported: its results, and its sub-samples', stay as
 * they are whoever asks. What is no result -- its identity, remarks and
 * weighing -- can still be put right.
 *
 * A sample in FINAL REPORT is done with: nothing about it, or its
 * sub-samples, changes any more, and it cannot be removed.
 *
 * Only the lab admin's stage correction opens either again.
 */

type Db = Prisma.TransactionClient | typeof prisma;

function onStages(keys: readonly string[]) {
  return { sample: { is: { currentStage: { is: { key: { in: [...keys] } } } } } } satisfies Prisma.LabRecordWhereInput;
}

const RESULTS_LOCKED = onStages(RESULTS_LOCKED_STAGE_KEYS);
const FINALIZED = onStages([FINAL_REPORT_STAGE_KEY]);

async function lockedRecords(recordIds: readonly string[], on: ReturnType<typeof onStages>, db: Db) {
  return db.labRecord.findMany({
    where: { id: { in: [...new Set(recordIds)] }, OR: [on, { parent: { is: on } }] },
    select: { id: true, sampleIdent: true, labCode: true },
  });
}

/** Refuses a save that would change the results of any of these records if one is of a reported sample. */
export async function refuseReported(recordIds: readonly string[], db: Db = prisma): Promise<void> {
  if (recordIds.length === 0) return;
  const reported = await lockedRecords(recordIds, RESULTS_LOCKED, db);
  if (reported.length === 0) return;
  throw new ApiError(
    `${reported.length} record(s) belong to a sample already in REPORT; their results can no longer be changed.`,
    409,
    "reported",
    { records: reported }
  );
}

/** Refuses any change to these records if one is of a sample in FINAL REPORT. */
export async function refuseFinalized(recordIds: readonly string[], db: Db = prisma): Promise<void> {
  if (recordIds.length === 0) return;
  const finalized = await lockedRecords(recordIds, FINALIZED, db);
  if (finalized.length === 0) return;
  throw finalizedError({ records: finalized });
}

/** Refuses any change to these samples if one is in FINAL REPORT. */
export async function refuseFinalizedSamples(sampleIds: readonly string[], db: Db = prisma): Promise<void> {
  if (sampleIds.length === 0) return;
  const finalized = await db.sample.findMany({
    where: { id: { in: [...new Set(sampleIds)] }, currentStage: { is: { key: FINAL_REPORT_STAGE_KEY } } },
    select: { id: true, sampleCode: true },
  });
  if (finalized.length === 0) return;
  throw finalizedError({ samples: finalized });
}

function finalizedError(details: Record<string, unknown>): ApiError {
  const count = Object.values(details).reduce<number>((sum, list) => sum + (list as unknown[]).length, 0);
  return new ApiError(
    `${count} sample(s) are in FINAL REPORT; their data is locked. Only the lab admin can move them back.`,
    409,
    "finalized",
    details
  );
}
