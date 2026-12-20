import { ASSAY_FIELDS, MAX_ASSAY_DECIMALS, type AssayField, type AssayFieldSpec } from "@/modules/lab/lib/records/assay";
import { blankNiTooHigh } from "@/modules/lab/lib/records/below-limit";
import type { RowValues } from "@/modules/lab/components/assay/results-grid";

/** What is wrong with a typed cell of the results grid: shared by the grid, the form and the paste sheet. */

/**
 * A typed number, as the server wants it.
 *
 * Commas are accepted as the decimal mark: it is what an Indonesian keyboard
 * and an Indonesian spreadsheet produce, and the old number box turned
 * "1,86" into an empty value that then saved as no result at all.
 */
export function normaliseNumber(raw: string): string {
  return raw.trim().replace(",", ".");
}

export type CellProblem = "notNumber" | "outOfRange" | "tooManyDecimals" | "blankNi";

/**
 * What is wrong with a typed value, or null. Empty is fine: it means "no
 * result". A leading "<" is too: below the detection limit, "<0.01".
 */
export function numberProblem(raw: string, max: number): CellProblem | null {
  const text = normaliseNumber(raw);
  if (text === "") return null;
  const value = text.replace(/^<\s*/, "");
  if (!/^\d+(\.\d+)?$/.test(value)) return "notNumber";
  // The column holds ten decimals; an eleventh would be rounded away silently.
  if ((value.split(".")[1]?.length ?? 0) > MAX_ASSAY_DECIMALS) return "tooManyDecimals";
  if (Number(value) > max) return "outOfRange";
  return null;
}

/** Whose row it is: a BLANK's Ni is held to BLANK_NI_MAX. */
type RowIdentity = { controlIdent?: string | null; sampleIdent?: string | null; isBlank?: boolean };

/** What is wrong with one assay cell of this row, or null. */
export function cellProblem(raw: string, field: AssayFieldSpec, record: RowIdentity): CellProblem | null {
  const problem = numberProblem(raw, field.max);
  if (problem) return problem;
  return field.key === "ni" && blankNiTooHigh(record, normaliseNumber(raw)) ? "blankNi" : null;
}

/** Every invalid cell in a row, in column order. */
export function rowProblems(row: RowValues, record: RowIdentity = {}): { field: AssayField; problem: CellProblem }[] {
  return ASSAY_FIELDS.flatMap((field) => {
    const problem = cellProblem(row[field.key], field, record);
    return problem ? [{ field: field.key, problem }] : [];
  });
}
