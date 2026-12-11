import "server-only";

import { ApiError } from "@/core/lib/http/api-response";
import { findAssayDuplicates } from "@/modules/lab/lib/records/assay-duplicates-server";
import { BARGING_DUPLICATE_CODE, BARGING_DUPLICATE_REFUSAL } from "@/modules/lab/lib/records/barging-rules";
import type { ImportPreviewRow } from "@/modules/lab/types";

/**
 * Marks the rows about to be written whose results read exactly like another
 * row's in this import, or another sample's already stored. A warning, not a
 * refusal: the summary counts them, and applying asks for `duplicates` -- but
 * for a barging sub-sample's (`noDuplicate`), which nothing allows.
 */
export async function markDuplicates(
  preview: ImportPreviewRow[],
  writes: { row: ImportPreviewRow; recordId: string | null; merged: Record<string, unknown> }[]
) {
  const found = await findAssayDuplicates(writes.map(({ row, recordId, merged }) => ({ id: row, recordId, merged })));
  for (const [row, { lines, samples }] of found) {
    if (lines) row.duplicateLines = lines.map((other) => other.line);
    if (samples) row.duplicateOf = samples;
  }
  return preview.filter((row) => row.duplicateLines || row.duplicateOf).length;
}

/** As with replacing results: saving look-alikes is a decision the request states. */
export function refuseDuplicates(preview: ImportPreviewRow[], count: number, blocked: number, allowed: boolean) {
  if (count === 0 || (allowed && blocked === 0)) return;
  throw new ApiError(
    blocked > 0
      ? BARGING_DUPLICATE_REFUSAL
      : `${count} row(s) have results that read exactly like another row's or another sample's.`,
    409,
    blocked > 0 ? BARGING_DUPLICATE_CODE : "duplicate",
    {
      duplicates: preview
        .filter((row) => row.duplicateLines || row.duplicateOf)
        .map((row) => ({ line: row.line, labCode: row.labCode, lines: row.duplicateLines, samples: row.duplicateOf })),
    }
  );
}
