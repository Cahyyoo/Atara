import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { ASSAY_KEYS, assayKey, assayWhere, groupDuplicates } from "@/modules/lab/lib/records/assay-duplicates";
import { ACTIVE_LAB_RECORD } from "@/modules/lab/lib/samples/soft-delete";

/** Stored samples named per duplicate row: enough to find them, not a list to read. */
const DUPLICATES_NAMED = 3;
/** Rows asked about in one query for stored look-alikes. */
const DUPLICATE_BATCH = 200;

type Db = Prisma.TransactionClient | typeof prisma;

/** A row about to be written: its results as they will stand, and the record it writes to, if it exists yet. */
export interface AssayWrite<Id> {
  id: Id;
  recordId: string | null;
  merged: Record<string, unknown>;
}

/** What a row reads like: other rows of the same save, and samples already stored. */
export interface AssayLookAlikes<Id> {
  lines?: Id[];
  samples?: string[];
}

/** A record's results once a row is written: a column the row does not carry keeps what is stored. */
export function mergedAssay(record: Record<string, unknown> | null, values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(ASSAY_KEYS.map((field) => [field, field in values ? values[field] : (record?.[field] ?? null)]));
}

/**
 * The rows of one save whose results read exactly like another row's in it,
 * or like another sample's already stored. Shared by the import and the typed
 * entry, so "the same results" means one thing however they were entered.
 *
 * Records this save writes are compared by their new results; what they hold
 * now is about to change. Rows without results are never flagged.
 */
export async function findAssayDuplicates<Id>(
  writes: readonly AssayWrite<Id>[],
  db: Db = prisma,
  /** Name the stored samples by Lab Code, for a caller the Sample ID is hidden from. */
  { hideIdent = false }: { hideIdent?: boolean } = {}
): Promise<Map<Id, AssayLookAlikes<Id>>> {
  const keyed = writes.map((write) => ({ ...write, key: assayKey(write.merged as Record<string, number | null>) }));
  const result = new Map<Id, AssayLookAlikes<Id>>();

  for (const [id, lines] of groupDuplicates(keyed.map(({ id, key }) => ({ id, key })))) {
    result.set(id, { lines });
  }

  const written = keyed.flatMap(({ recordId }) => (recordId ? [recordId] : []));
  const unique = [...new Map(keyed.filter((entry) => entry.key !== null).map((entry) => [entry.key!, entry.merged])).entries()];
  const storedByKey = new Map<string, string[]>();
  for (let start = 0; start < unique.length; start += DUPLICATE_BATCH) {
    const batch = unique.slice(start, start + DUPLICATE_BATCH);
    const found = await db.labRecord.findMany({
      where: {
        ...ACTIVE_LAB_RECORD,
        // A reference sample is meant to read the same every time.
        controlIdent: null,
        ...(written.length ? { id: { notIn: written } } : {}),
        OR: batch.map(([, merged]) => assayWhere(merged as Record<string, number | null>)),
      },
      select: {
        labCode: true,
        sampleIdent: true,
        sample: { select: { sampleCode: true } },
        ...Object.fromEntries(ASSAY_KEYS.map((key) => [key, true])),
      },
      take: DUPLICATE_BATCH * DUPLICATES_NAMED,
    });
    for (const record of found) {
      const key = assayKey(record as unknown as Record<string, number | null>);
      if (key === null) continue;
      const names = storedByKey.get(key) ?? [];
      const name = (hideIdent ? null : record.sampleIdent) ?? record.labCode ?? record.sample?.sampleCode ?? "—";
      if (names.length < DUPLICATES_NAMED) storedByKey.set(key, [...names, name]);
    }
  }
  for (const { id, key } of keyed) {
    const samples = key ? storedByKey.get(key) : undefined;
    if (samples) result.set(id, { ...result.get(id), samples });
  }
  return result;
}
