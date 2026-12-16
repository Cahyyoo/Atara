import { normaliseNumber, type CellField, type RowValues } from "@/modules/lab/components/assay/results-grid";
import {
  ASSAY_FIELDS,
  INSTRUMENT_FIELDS,
  type AssayField,
  type InstrumentField,
} from "@/modules/lab/lib/records/assay";
import { parseWitaInput } from "@/core/lib/wita-time";
import { markBelow, readBelowLimit } from "@/modules/lab/lib/records/below-limit";
import type { Overwrite } from "@/modules/lab/lib/records/overwrite";
import { duplicateGroups, type DuplicateGroup } from "@/modules/lab/lib/records/assay-duplicates";
import type { BulkDuplicate, LabRecordListItemDTO } from "@/modules/lab/types";

/**
 * How many samples still read better as a form than as a grid.
 *
 * Three cards fit a screen at once. Past that the stack grows longer than the
 * sideways scroll it was saving, and comparing a column down the rows -- what
 * a table is for -- starts to be worth more.
 */
export const FORM_UP_TO = 3;

export type Column = AssayField | InstrumentField | "remarks";

/** One row of the grid as the bulk save takes it. */
export function toPayload(id: string, row: RowValues): Record<string, string | number | null> {
  const record: Record<string, string | number | null> = { id };
  for (const field of ASSAY_FIELDS) {
    const raw = normaliseNumber(row[field.key]);
    // "<0.01" goes as text; the server keeps the figure and the "<".
    const below = raw.startsWith("<") ? readBelowLimit(raw) : null;
    record[field.key] = raw === "" ? null : below !== null ? markBelow(below) : Number(raw);
  }
  for (const field of INSTRUMENT_FIELDS) {
    const raw = row[field.key].trim();
    // An empty box means "not recorded" and has to reach the server as
    // null; sending "" would store an empty string as a measurement.
    record[field.key] =
      raw === "" ? null : field.kind === "datetime" ? (parseWitaInput(raw)?.toISOString() ?? null) : raw;
  }
  record.remarks = row.remarks.trim() || null;
  return record;
}

/** Results already there that a save would replace, per record. */
export interface Replaced {
  id: string;
  label: string;
  fields: Overwrite[];
}
export const ALL_COLUMNS: Column[] = [
  ...ASSAY_FIELDS.map((field) => field.key),
  ...INSTRUMENT_FIELDS.map((field) => field.key),
  "remarks",
];

/** The rows with only the replaced boxes put back to what was there. */
export function restoreReplaced(
  previous: Record<string, RowValues>,
  replacing: Replaced[],
  original: Record<string, RowValues>
): Record<string, RowValues> {
  const next = { ...previous };
  for (const entry of replacing) {
    const row = { ...next[entry.id] };
    for (const field of entry.fields) {
      row[field.field as CellField] = original[entry.id][field.field as CellField];
    }
    next[entry.id] = row;
  }
  return next;
}

/**
 * The server's look-alikes (a 409 "duplicate" from the bulk save) as the
 * warning lists them: by the row's number on screen and its Sample ID.
 */
export function duplicatesOnScreen(found: readonly BulkDuplicate[], records: readonly LabRecordListItemDTO[]): DuplicateGroup[] {
  const rowOf = (id: string | null) => records.findIndex((entry) => entry.id === id) + 1;
  const labelOf = (id: string | null) => {
    const record = records.find((entry) => entry.id === id);
    return record?.sampleIdent ?? record?.labCode ?? record?.sample.sampleCode ?? "";
  };
  return duplicateGroups(
    found.map((entry) => ({ row: rowOf(entry.id), label: labelOf(entry.id), lines: entry.lines?.map(rowOf), samples: entry.samples }))
  );
}
