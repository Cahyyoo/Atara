import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { BARGING_CODE, BARGING_MARKER_CODES } from "@/modules/lab/lib/samples/barging-subs";

/** What the server holds a barging sample's results to (see barging-subs.ts). */

type Db = Prisma.TransactionClient | typeof prisma;

export const TITLE_REFUSAL = "A barging sample has no results of its own: enter them on its sub-samples.";

export const BARGING_CODE_REFUSAL =
  "A barging sample has three sub-samples of each kind -- (1) to (3), ORI-1 to ORI-3, MC-1 to MC-3: this row would be one more.";

/** The id of the BG master option, or null while there is none. */
export async function bargingOptionId(db: Db = prisma): Promise<string | null> {
  const option = await db.masterOption.findUnique({
    where: { kind_code: { kind: "NON_PROD", code: BARGING_CODE } },
    select: { id: true },
  });
  return option?.id ?? null;
}

/** Those of these records that are barging titles: their results go on their subs. */
export async function bargingTitleIds(ids: readonly string[], db: Db = prisma): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const titles = await db.labRecord.findMany({
    where: { id: { in: [...new Set(ids)] }, subs: { some: { subCode: { in: [...BARGING_MARKER_CODES] } } } },
    select: { id: true },
  });
  return new Set(titles.map((title) => title.id));
}
