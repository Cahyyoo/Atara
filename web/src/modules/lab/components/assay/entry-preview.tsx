"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/core/lib/utils";
import { ASSAY_FIELDS } from "@/modules/lab/lib/records/assay";
import { BARGING_GROUPS, bargingGroupOf } from "@/modules/lab/lib/samples/barging-subs";
import { isRowDirty, type RowValues } from "@/modules/lab/components/assay/results-grid";
import { titleIdent } from "@/modules/lab/components/assay/entry-rows";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

const hasResult = (row: RowValues | undefined) =>
  row !== undefined && ASSAY_FIELDS.some((field) => row[field.key].trim() !== "");

type ChipState = "empty" | "typed" | "saved";

const CHIP: Record<ChipState, string> = {
  empty: "border-dashed text-muted-foreground",
  typed: "border-amber-400 bg-amber-100/70 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200",
  saved: "border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
};

/**
 * Which sample the results being typed belong to, pinned above the boxes: the
 * sample, the heading and the number of the row the cursor is in. A sample's
 * sub-samples are laid out beside it, each a button to its row, so it is
 * plain which are done and which comes next.
 */
export function EntryPreview({
  records,
  values,
  original,
  activeRow,
  onGoToRow,
}: {
  records: readonly LabRecordListItemDTO[];
  values: Record<string, RowValues>;
  original: Record<string, RowValues>;
  activeRow: number;
  onGoToRow: (row: number) => void;
}) {
  const t = useTranslations("assay.preview");
  const tGroup = useTranslations("database.subs");
  const at = Math.min(activeRow, records.length - 1);
  const record = records[at];
  if (!record) return null;

  const group = bargingGroupOf(record.subCode);
  const stateOf = (id: string): ChipState => {
    if (!values[id] || !original[id] || !hasResult(values[id])) return "empty";
    return isRowDirty(original[id], values[id]) ? "typed" : "saved";
  };
  const filled = records.filter((entry) => hasResult(values[entry.id])).length;

  // The sub-samples on screen of the sample being filled, under their headings.
  const siblings = record.parentId
    ? records.flatMap((entry, row) => (entry.parentId === record.parentId ? [{ entry, row }] : []))
    : [];
  const sections = [...BARGING_GROUPS, null]
    .map((name) => ({ name, rows: siblings.filter(({ entry }) => bargingGroupOf(entry.subCode) === name) }))
    .filter((section) => section.rows.length > 0);

  const path = [
    record.sample.sampleCode,
    ...(group ? [tGroup("group", { group })] : []),
    ...(record.subCode ? [record.subCode] : []),
  ];

  return (
    <div
      role="group"
      aria-label={t("label")}
      className="sticky top-3 z-20 flex flex-col gap-2 rounded-2xl border border-primary/40 bg-background/95 px-4 py-3 shadow-raised backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="text-xs font-medium text-muted-foreground">{t("now")}</span>
        <span aria-live="polite" className="text-base font-semibold [overflow-wrap:anywhere]">
          {path.join(" › ")}
        </span>
        <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{titleIdent(record)}</span>
        <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {t("row", { row: at + 1, total: records.length })} · {t("filled", { count: filled })}
        </span>
      </div>
      {sections.length > 0 ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1.5">
          {sections.map((section) => (
            <div key={section.name ?? ""} className="flex flex-wrap items-center gap-1.5">
              {section.name ? (
                <span className="text-xs text-muted-foreground">{tGroup("group", { group: section.name })}</span>
              ) : null}
              {section.rows.map(({ entry, row }) => {
                const state = stateOf(entry.id);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-current={row === at ? "true" : undefined}
                    title={t(state)}
                    onClick={() => onGoToRow(row)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums",
                      CHIP[state],
                      row === at && "ring-2 ring-primary"
                    )}
                  >
                    {entry.subCode}
                    <span className="sr-only">, {t(state)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
