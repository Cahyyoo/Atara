import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import {
  BARGING_MARKER_CODES,
  BARGING_SUB_CODES,
  bargingGroupOf,
  isBargingTitle,
} from "@/modules/lab/lib/samples/barging-subs";

/**
 * Which records a sample is exported as, on the Formulir Analysis Result.
 *
 * A barging sample is reported as its nine subs alone, whether or not subs
 * were asked for: its title holds no results. They stand as rows of their
 * own -- numbered, and in the batch's average -- so `barging` says not to
 * treat them as subs. Any other sample: itself, then its subs when asked for.
 */
export function exportedRows<R extends { subs: readonly { subCode: string | null }[] }>(
  row: R,
  withSubs: boolean
): { rows: (R | R["subs"][number])[]; barging: boolean } {
  if (isBargingTitle(row)) {
    return { rows: row.subs.filter((sub) => bargingGroupOf(sub.subCode) !== null), barging: true };
  }
  return { rows: [row, ...(withSubs ? row.subs : [])], barging: false };
}

/**
 * How many rows an export of the records matching [where] holds, for its
 * limit. A barging title is counted though it is not exported: a little
 * over, never under.
 */
export async function countExportRows(where: Prisma.LabRecordWhereInput, withSubs: boolean): Promise<number> {
  const bargingTitle = { subs: { some: { subCode: { in: [...BARGING_MARKER_CODES] } } } };
  const subs: Prisma.LabRecordWhereInput = withSubs
    ? { parent: { is: where } }
    : { subCode: { in: [...BARGING_SUB_CODES] }, parent: { is: { AND: [where, bargingTitle] } } };
  return (await prisma.labRecord.count({ where })) + (await prisma.labRecord.count({ where: subs }));
}
