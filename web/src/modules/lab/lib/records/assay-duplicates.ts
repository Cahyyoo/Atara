import { ASSAY_FIELDS, MAX_ASSAY_DECIMALS } from "@/modules/lab/lib/records/assay";
import { readBelowLimit } from "@/modules/lab/lib/records/below-limit";

/**
 * Results that read exactly like another sample's.
 *
 * Two samples almost never assay alike to the last decimal in every one of
 * the 18 results, so a row that does is most often a line pasted twice, or
 * pasted against the wrong Sample ID. Refused outright: no confirmation lets
 * two samples be saved with the same results.
 *
 * Kept pure, so the import route, the paste sheet and the tests all read
 * "the same results" one way.
 */

export const DUPLICATE_REFUSAL = "Results cannot be the same as another row's or another sample's.";

/** The code a save is refused with when results read like another's: no confirmation lets it through. */
export const DUPLICATE_BLOCKED_CODE = "duplicate-blocked";

/** The 18 stored results, in a fixed order. */
export const ASSAY_KEYS = ASSAY_FIELDS.map((field) => field.key);

type AssayValues = Partial<Record<string, number | string | null | undefined>>;

/** How a value is stored: to ten decimals, as the DECIMAL(14,10) columns hold it. */
export function assayValue(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  // "<0.01" is compared by its figure, as it is stored.
  const number = typeof value === "string" ? (readBelowLimit(value) ?? Number(value)) : Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(MAX_ASSAY_DECIMALS)) : null;
}

/** Fewer results than this filled in say nothing about which sample a row is. */
export const MIN_ASSAY_COMPARED = 2;

/**
 * A row's results as one string, or null when it has too few to compare: an
 * empty row is like every other empty row, and one Ni of 1.24 like any other
 * sample's first Ni of 1.24 -- neither says the row is pasted twice.
 */
export function assayKey(values: AssayValues): string | null {
  const parts = ASSAY_KEYS.map((key) => assayValue(values[key]));
  if (parts.filter((part) => part !== null).length < MIN_ASSAY_COMPARED) return null;
  return parts.map((part) => (part === null ? "-" : part.toFixed(MAX_ASSAY_DECIMALS))).join("|");
}

/**
 * The stored-value filter that finds other records with exactly these
 * results, empty ones as empty.
 *
 * Each value goes as text, not as a number: Prisma sent the number 0.808 to
 * MySQL as 0.8080000000000001, which no stored DECIMAL equals, so a sample
 * already holding the same results was never found. Text is bound exactly.
 */
export function assayWhere(values: AssayValues): Record<string, string | null> {
  return Object.fromEntries(
    ASSAY_KEYS.map((key) => {
      const value = assayValue(values[key]);
      return [key, value === null ? null : String(value)];
    })
  );
}

/**
 * Which rows share their results with which others: for each row with a key,
 * the ids of the other rows with the same one. Rows alone with their key are
 * left out.
 */
export function groupDuplicates<Id>(rows: readonly { id: Id; key: string | null }[]): Map<Id, Id[]> {
  const byKey = new Map<string, Id[]>();
  for (const { id, key } of rows) {
    if (key === null) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), id]);
  }
  const duplicates = new Map<Id, Id[]>();
  for (const ids of byKey.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) duplicates.set(id, ids.filter((other) => other !== id));
  }
  return duplicates;
}

/** A row flagged as a look-alike, as a screen knows it. */
export interface DuplicateEntry {
  /** Its row number on the sheet or in the import. */
  row: number;
  /** Its Sample ID, as typed. */
  label: string;
  /** Other rows with exactly the same results. */
  lines?: number[];
  /** Stored samples with exactly the same results. */
  samples?: string[];
}

/** What a warning lists: rows alike among themselves, or a row like a stored sample. */
export type DuplicateGroup =
  | { kind: "rows"; rows: { row: number; label: string }[] }
  | { kind: "stored"; row: number; label: string; samples: string[] };

/**
 * The flagged rows as a reader takes them in: each set of rows alike among
 * themselves once ("rows 2, 3 and 7"), then each row like a stored sample,
 * in row order.
 */
export function duplicateGroups(entries: readonly DuplicateEntry[]): DuplicateGroup[] {
  const labelOf = new Map(entries.map((entry) => [entry.row, entry.label]));
  const seen = new Set<string>();
  const groups: DuplicateGroup[] = [];
  for (const entry of [...entries].sort((a, b) => a.row - b.row)) {
    if (!entry.lines?.length) continue;
    const rows = [...new Set([entry.row, ...entry.lines])].sort((a, b) => a - b);
    const key = rows.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push({ kind: "rows", rows: rows.map((row) => ({ row, label: labelOf.get(row) ?? "" })) });
  }
  for (const entry of [...entries].sort((a, b) => a.row - b.row)) {
    if (entry.samples?.length) groups.push({ kind: "stored", row: entry.row, label: entry.label, samples: entry.samples });
  }
  return groups;
}
