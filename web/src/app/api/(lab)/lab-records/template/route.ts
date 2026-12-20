import { route } from "@/core/lib/http/api-route";
import { exportResponse } from "@/core/lib/sheets/export-response";
import { ASSAY_FIELDS } from "@/modules/lab/lib/records/assay";
import type { SheetColumn, SheetRow } from "@/core/lib/sheets/xlsx";
import { hidesSampleIdentFor } from "@/modules/lab/lib/settings/ident-visibility";

/**
 * An empty sheet in the shape results are read back in.
 *
 * Two shapes, because the two ways of getting results in ask different things
 * of a sheet, and one template pretending to serve both would produce files
 * that are refused by the screen that offered them.
 *
 * "instrument" is the layout the assay machine prints: the timestamp, the
 * eighteen elements, then the method and the solution id. It names no sample,
 * which is exactly why it belongs to the paste screen -- there, rows are
 * matched to the samples that were ticked, in order.
 *
 * "keyed" is the same columns with Sample ID in front. The import screen ticks
 * nothing, so a key column is the only thing that can say which sample a row
 * belongs to. Without it every row would be refused, and guessing instead
 * would write results onto the wrong sample.
 *
 * "labCode" is the same again with the Lab Code in front: the paste sheet's
 * key, Tempel via Kode Lab.
 */

type Shape = "instrument" | "keyed" | "labCode";

/** The elements, in the order the instrument prints them. */
const ASSAY_COLUMNS: SheetColumn[] = ASSAY_FIELDS.map((field) => ({
  header: field.csvLabel,
  key: field.key,
  width: 13,
}));

const TRAILING: SheetColumn[] = [
  { header: "Measurement Method", key: "measurementMethod", width: 22 },
  { header: "Solution ID", key: "solutionId", width: 14 },
  { header: "Xray Instrument", key: "xrayInstrument", width: 16 },
];

const SHAPES: Record<Shape, { columns: SheetColumn[]; filename: string }> = {
  instrument: {
    columns: [
      { header: "Measurement Finished", key: "measurementFinished", width: 22 },
      ...ASSAY_COLUMNS,
      ...TRAILING,
    ],
    filename: "results-template",
  },
  keyed: {
    columns: [
      { header: "Sample ID", key: "sampleIdent", width: 30 },
      { header: "Measurement Finished", key: "measurementFinished", width: 22 },
      ...ASSAY_COLUMNS,
      ...TRAILING,
    ],
    filename: "results-template-sample-id",
  },
  labCode: {
    columns: [
      { header: "Kode Lab", key: "labCode", width: 30 },
      { header: "Measurement Finished", key: "measurementFinished", width: 22 },
      ...ASSAY_COLUMNS,
      ...TRAILING,
    ],
    filename: "results-template-kode-lab",
  },
};

function shapeOf(raw: string | null): Shape {
  return raw === "keyed" || raw === "labCode" ? raw : "instrument";
}

export const GET = route({ capability: "enterResults" }, async ({ request, session }) => {
  const { searchParams } = new URL(request.url);
  const asked = shapeOf(searchParams.get("shape"));
  // An analyst's import is keyed by Lab Code: a Sample ID column would be refused.
  const shape = SHAPES[asked === "keyed" && hidesSampleIdentFor(session) ? "labCode" : asked];

  /**
   * Headings and nothing else.
   *
   * A template with example rows in it gets filled in around them and
   * imported with the examples still there, and an invented lab code is a
   * row that matches nothing -- or worse, one that matches something.
   */
  const rows = async function* (): AsyncIterable<SheetRow> {};

  return exportResponse({
    format: searchParams.get("format") ?? "xlsx",
    sheetName: "Results",
    baseFilename: shape.filename,
    columns: shape.columns,
    rows,
    // It comes back in through the importer: no banner rows above the headers.
    plain: true,
  });
});
