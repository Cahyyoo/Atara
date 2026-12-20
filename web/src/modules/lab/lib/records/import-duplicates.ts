import "server-only";

import { ApiError } from "@/core/lib/http/api-response";
import { findAssayDuplicates } from "@/modules/lab/lib/records/assay-duplicates-server";
import { DUPLICATE_BLOCKED_CODE, DUPLICATE_REFUSAL } from "@/modules/lab/lib/records/assay-duplicates";
import type { ImportPreviewRow } from "@/modules/lab/types";

/**
 * Marks the rows about to be written whose results read exactly like another
 * row's in this import, or another sample's already stored. The preview shows
 * them; applying refuses them (`refuseDuplicates`).
 */
export async function markDuplicates(
  preview: ImportPreviewRow[],
  writes: { row: ImportPreviewRow; recordId: string | null; merged: Record<string, unknown> }[],
  { hideIdent = false }: { hideIdent?: boolean } = {}
) {
  const found = await findAssayDuplicates(
    writes.map(({ row, recordId, merged }) => ({ id: row, recordId, merged })),
    undefined,
    { hideIdent }
  );
  for (const [row, { lines, samples }] of found) {
    if (lines) row.duplicateLines = lines.map((other) => other.line);
    if (samples) row.duplicateOf = samples;
  }
  return preview.filter((row) => row.duplicateLines || row.duplicateOf).length;
}

/** Results like another's are refused outright: nothing in the request lets them through. */
export function refuseDuplicates(preview: ImportPreviewRow[], count: number) {
  if (count === 0) return;
  throw new ApiError(DUPLICATE_REFUSAL, 409, DUPLICATE_BLOCKED_CODE, {
    duplicates: preview
      .filter((row) => row.duplicateLines || row.duplicateOf)
      .map((row) => ({ line: row.line, labCode: row.labCode, lines: row.duplicateLines, samples: row.duplicateOf })),
  });
}
