import { ASSAY_FIELDS, formatAssayValue } from "@/modules/lab/lib/records/assay";
import { isRepeatableIdent } from "@/modules/lab/lib/samples/sample-ident";

/**
 * A result read below the instrument's detection limit: "<0.01".
 *
 * The figure is kept in its column like any other, so averages, the duplicate
 * check and Odoo go on reading a number; the "<" is remembered beside it, in
 * the record's `belowLimit` list of assay keys. On its way in and out of a
 * save the value travels as the text "<0.01" -- one spelling -- so a diff, the
 * audit trail and the overwrite question all see the mark change.
 *
 * Pure, and free of Prisma: the entry grid uses the same rule as the API.
 */

/** "<0.01", "< 0,01": a "<" and a plain figure. */
export const BELOW_LIMIT = /^<\s*(\d+(?:[.,]\d+)?)$/;

const ASSAY_KEYS: readonly string[] = ASSAY_FIELDS.map((field) => field.key);

/** The figure behind "<0.01", or null when the text is not one. */
export function readBelowLimit(text: string): number | null {
  const match = BELOW_LIMIT.exec(text.trim());
  return match ? Number(match[1].replace(",", ".")) : null;
}

/** The one spelling a below-limit value travels and is compared in. */
export function markBelow(value: number): string {
  return `<${value}`;
}

/** The assay keys a record holds below the limit, read from its stored list. */
export function belowLimitKeys(record: { belowLimit?: unknown } | null | undefined): string[] {
  const list = record?.belowLimit;
  return Array.isArray(list) ? list.filter((key): key is string => typeof key === "string") : [];
}

/** The record with its below-limit results spelled "<0.01", to compare an update against. */
export function withMarks<T extends object>(record: T): T {
  const keys = belowLimitKeys(record);
  if (keys.length === 0) return record;
  const values = record as Record<string, unknown>;
  const marked: Record<string, unknown> = { ...values };
  for (const key of keys) {
    const value = values[key];
    if (value !== null && value !== undefined) marked[key] = markBelow(Number(value));
  }
  return marked as T;
}

/**
 * The update as it is written: "<0.01" becomes 0.01 in its column, and the
 * record's list gains the key; an assay sent without a "<" leaves the list,
 * one not sent keeps whatever mark it had.
 */
export function splitMarks(
  values: Record<string, unknown>,
  record: { belowLimit?: unknown } | null | undefined
): Record<string, unknown> {
  const sent = ASSAY_KEYS.filter((key) => values[key] !== undefined);
  if (sent.length === 0) return values;
  const below = new Set(belowLimitKeys(record));
  const written: Record<string, unknown> = { ...values };
  for (const key of sent) {
    const value = values[key];
    const figure = typeof value === "string" ? readBelowLimit(value) : null;
    if (figure === null) {
      below.delete(key);
    } else {
      written[key] = figure;
      below.add(key);
    }
  }
  written.belowLimit = ASSAY_KEYS.filter((key) => below.has(key));
  return written;
}

/** A stored result for display: "<0.01" when it was read below the limit. */
export function formatMarkedAssay(value: number, below: boolean, minDecimals: number): string {
  return `${below ? "<" : ""}${formatAssayValue(value, minDecimals)}`;
}

/** The highest Ni a BLANK may read: more says the blank was contaminated. */
export const BLANK_NI_MAX = 0.5;

/**
 * A BLANK: the XRF's own blank reading ("BLANK", a control), or a barcoded
 * sample -- or its sub-sample -- whose Sample ID carries the BLANK code.
 * Where the Sample ID was withheld (ident-visibility.ts), the server said so
 * in `isBlank`.
 */
export function isBlankRecord(record: {
  controlIdent?: string | null;
  sampleIdent?: string | null;
  isBlank?: boolean;
}): boolean {
  if (record.isBlank !== undefined) return record.isBlank;
  if (record.controlIdent?.toUpperCase() === "BLANK") return true;
  return record.sampleIdent ? isRepeatableIdent(record.sampleIdent) : false;
}

/** The figure an entered or stored value stands for, "<0.01" included. */
function figureOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    const below = readBelowLimit(value);
    if (below !== null) return below;
    const number = Number(value.replace(",", "."));
    return Number.isFinite(number) ? number : null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Whether this Ni is too high for a BLANK record. 0.5 itself is allowed. */
export function blankNiTooHigh(
  record: { controlIdent?: string | null; sampleIdent?: string | null; isBlank?: boolean },
  ni: unknown
): boolean {
  const figure = figureOf(ni);
  return figure !== null && figure > BLANK_NI_MAX && isBlankRecord(record);
}

/** What the API says when it refuses one. */
export const BLANK_NI_REFUSAL = `A BLANK's Ni cannot be more than ${BLANK_NI_MAX}.`;
export const BLANK_NI_CODE = "blank_ni";
