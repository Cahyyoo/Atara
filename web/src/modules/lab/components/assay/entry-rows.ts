import type { LabRecordListItemDTO } from "@/modules/lab/types";
import { legacyKeyReadings, normalizeSampleKey, sampleIdentKeys, subKey } from "@/modules/lab/lib/samples/sample-ident";
import { bargingGroupOf, isBargingTitle, numberBargingKeys, type BargingGroup } from "@/modules/lab/lib/samples/barging-subs";

/** The most rows the entry screen opens on: what one save takes. */
export const ENTRY_MAX_ROWS = 200;

/**
 * The rows to fill in for what was ticked: a barging sample is a title, so
 * its sub-samples stand in for it. Each row once, whether it was ticked
 * itself, through its title, or both.
 */
export function entryRows(ticked: readonly LabRecordListItemDTO[]): LabRecordListItemDTO[] {
  const rows = ticked.flatMap((record) => (isBargingTitle(record) ? (record.subs ?? []) : [record]));
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

/**
 * The row each Sample ID or Lab Code of a pasted block belongs to, null where
 * it is none of them, read as the paste sheet reads one: spaces and slashes
 * alike, the sack count optional. Null altogether when no row has either.
 *
 * Where the Sample ID is withheld (an analyst's rows), only the Lab Code
 * matches: a block keyed by Sample ID lands nowhere rather than in order.
 *
 * A key with no bracket and no row of its own is a barging sample's, whose
 * rows are its subs: it lands on its default ones, (1) to (3) in order.
 */
export function rowsByIdent(records: readonly LabRecordListItemDTO[], idents: readonly string[]): (number | null)[] | null {
  const rowAt = new Map<string, number | null>();
  const add = (key: string, row: number) => rowAt.set(key, rowAt.has(key) && rowAt.get(key) !== row ? null : row);
  records.forEach((record, row) => {
    // Two rows under one key are neither's: nothing is guessed.
    for (const key of sampleIdentKeys(record.sampleIdent, record.sackCount)) add(key, row);
    if (record.labCode) add(normalizeSampleKey(record.labCode).full, row);
  });
  const byLabCodeOnly = records.some((record) => record.identHidden);
  if (rowAt.size === 0) return byLabCodeOnly ? idents.map(() => null) : null;
  const keyOf = (ident: string) => {
    const { base, code } = normalizeSampleKey(ident);
    return [base, ...legacyKeyReadings(base)].map((reading) => subKey(reading, code)).find((each) => rowAt.has(each));
  };
  const routed = idents.map((ident) =>
    ident.trim() && !ident.trimEnd().endsWith(")") && keyOf(ident) === undefined ? `${ident.trim()} (DEFAULT)` : ident
  );
  return numberBargingKeys(routed).map((ident) => {
    const key = keyOf(ident);
    return key === undefined ? null : rowAt.get(key)!;
  });
}

/** A row by name: its barcode, and its code where it is a sub-sample. */
export function rowName(record: LabRecordListItemDTO): string {
  return record.subCode ? `${record.sample.sampleCode} (${record.subCode})` : record.sample.sampleCode;
}

/** The Sample ID of the sample a row belongs to: a sub's without its code. */
export function titleIdent(record: LabRecordListItemDTO): string | null {
  const ident = record.sampleIdent ?? record.labCode;
  const suffix = record.subCode ? ` (${record.subCode})` : "";
  return ident && suffix && ident.endsWith(suffix) ? ident.slice(0, -suffix.length) : ident;
}

/** What stands above a row: its barging sample's title where that begins, and its heading where that does. */
export interface RowHeading {
  title: boolean;
  group: BargingGroup | null;
}

export function headingAbove(records: readonly LabRecordListItemDTO[], index: number): RowHeading {
  const record = records[index];
  const group = bargingGroupOf(record.subCode);
  if (!group) return { title: false, group: null };
  const before = index > 0 ? records[index - 1] : null;
  const title = before?.parentId !== record.parentId || bargingGroupOf(before?.subCode) === null;
  return { title, group: title || bargingGroupOf(before?.subCode) !== group ? group : null };
}
