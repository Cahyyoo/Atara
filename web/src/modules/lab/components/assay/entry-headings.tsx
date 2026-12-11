"use client";

import { useTranslations } from "next-intl";
import { TableCell, TableRow } from "@/core/components/ui/table";
import { headingAbove, titleIdent } from "@/modules/lab/components/assay/entry-rows";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

/**
 * The title and the heading a barging sub-sample stands under, above the
 * first row of each. No boxes and no row number of their own, so a pasted
 * block lands on the same rows with them or without.
 */
export function EntryHeadings({
  records,
  index,
  columnCount,
}: {
  records: readonly LabRecordListItemDTO[];
  index: number;
  columnCount: number;
}) {
  const t = useTranslations("database.subs");
  const heading = headingAbove(records, index);
  return (
    <>
      {heading.title ? (
        <TableRow className="bg-muted/60 hover:bg-muted/60">
          <TableCell colSpan={columnCount} className="py-1.5 font-mono text-xs font-semibold">
            {titleIdent(records[index])}
          </TableCell>
        </TableRow>
      ) : null}
      {heading.group ? (
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          <TableCell colSpan={columnCount} className="py-1 pl-6 text-xs font-medium text-muted-foreground">
            {t("group", { group: heading.group })}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
