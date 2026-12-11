import type { LabRecordListItemDTO } from "@/modules/lab/types";
import { bargingGroupOf, isBargingTitle, type BargingGroup } from "@/modules/lab/lib/samples/barging-subs";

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
