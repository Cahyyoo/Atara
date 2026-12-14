import "server-only";

import { prisma } from "@/core/lib/prisma";
import { normalizeSampleKey } from "@/modules/lab/lib/samples/sample-ident";
import { ACTIVE_SAMPLE_RELATION } from "@/modules/lab/lib/samples/soft-delete";
import { PARENT_INCLUDE, resolveOnParent, type KeyResolution, type Parent } from "@/modules/lab/lib/records/sub-records";

/** How many lab codes one look-up query is given at a time. */
const CODES_PER_QUERY = 1000;

/**
 * What each pasted Lab Code names, looked up across every live sample -- the
 * paste sheet's key, where `resolvePastedKeys` reads a Sample ID.
 *
 * A Lab Code is matched as it is, case and the spaces around it aside: it is
 * one token, so none of a Sample ID's two separators or its optional sack
 * count apply. A bracketed code after it names a sub-sample -- the one there
 * already, or a new one: "SPR.QLAB.20261212.006 (-20)". A code is unique, so
 * nothing is ambiguous; one that names no live sample is unknown.
 */
export async function resolvePastedLabCodes(keys: readonly string[]): Promise<KeyResolution[]> {
  const read = keys.map((key) => ({ key, ...normalizeSampleKey(key, { slashes: false }) }));
  const codes = [...new Set(read.map((entry) => entry.base).filter(Boolean))];

  const parents: Parent[] = [];
  for (let at = 0; at < codes.length; at += CODES_PER_QUERY) {
    parents.push(
      ...(await prisma.labRecord.findMany({
        where: { parentId: null, ...ACTIVE_SAMPLE_RELATION, labCode: { in: codes.slice(at, at + CODES_PER_QUERY) } },
        include: PARENT_INCLUDE,
      }))
    );
  }
  const byCode = new Map(parents.map((parent) => [parent.labCode!.toUpperCase(), parent]));

  return read.map((entry): KeyResolution => {
    const parent = byCode.get(entry.base);
    return parent ? resolveOnParent(entry.key, parent, entry.code) : { key: entry.key, status: "unknown" };
  });
}
