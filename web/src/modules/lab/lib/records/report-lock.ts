import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { ApiError } from "@/core/lib/http/api-response";
import { REPORT_STAGE_KEY } from "@/modules/lab/lib/stages/stages";

/**
 * A sample in REPORT is reported: its results, and its sub-samples', stay as
 * they are whoever asks. Only taking the sample back to ANALISA (a stage
 * correction) opens them again. What is no result -- its identity, remarks
 * and weighing -- can still be put right.
 */

type Db = Prisma.TransactionClient | typeof prisma;

const IN_REPORT = { sample: { is: { currentStage: { is: { key: REPORT_STAGE_KEY } } } } } satisfies Prisma.LabRecordWhereInput;

/** Refuses a save that would change the results of any of these records if one is of a reported sample. */
export async function refuseReported(recordIds: readonly string[], db: Db = prisma): Promise<void> {
  if (recordIds.length === 0) return;
  const reported = await db.labRecord.findMany({
    where: { id: { in: [...new Set(recordIds)] }, OR: [IN_REPORT, { parent: { is: IN_REPORT } }] },
    select: { id: true, sampleIdent: true, labCode: true },
  });
  if (reported.length === 0) return;
  throw new ApiError(
    `${reported.length} record(s) belong to a sample already in REPORT; their results can no longer be changed.`,
    409,
    "reported",
    { records: reported }
  );
}
