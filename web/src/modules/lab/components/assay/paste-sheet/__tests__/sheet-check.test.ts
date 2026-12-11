import { describe, expect, it } from "vitest";
import {
  checkText,
  lineOf,
  pendingLines,
  progressOf,
  pruneVerdicts,
  rememberVerdicts,
  sheetDuplicates,
  type Verdict,
} from "@/modules/lab/components/assay/paste-sheet/sheet-check";
import type { SheetRow } from "@/modules/lab/components/assay/paste-sheet/sheet-text";

/** Checking only what changed: a verdict is kept by a row's text until the text changes. */

const KEYS = ["sampleIdent", "ni"];

describe("a row's line", () => {
  it("is worked out once per row object, and again when the columns change", () => {
    const row = { sampleIdent: "A-1", ni: "1.5" };
    expect(lineOf(row, KEYS)).toBe("A-1\t1.5");
    expect(lineOf(row, KEYS)).toBe(lineOf(row, KEYS));
    expect(lineOf(row, ["ni"])).toBe("1.5");
  });
});

describe("what still needs checking", () => {
  it("is only the filled rows whose text has no verdict, each text once", () => {
    const rows: SheetRow[] = [{ sampleIdent: "A-1", ni: "1.5" }, {}, { sampleIdent: "A-2", ni: "1.6" }, { sampleIdent: "A-2", ni: "1.6" }];
    const cache = new Map<string, Verdict>([["A-1\t1.5", { labCode: "A-1", status: "update", changes: {} }]]);
    expect(pendingLines(rows, KEYS, cache)).toEqual(["A-2\t1.6"]);
  });

  it("is sent with the instrument's headings, and answered by line", () => {
    const batch = ["A-2\t1.6", "A-3\tx"];
    expect(checkText(KEYS, batch)).toBe("Sample ID\tNi (%)\nA-2\t1.6\nA-3\tx");

    const cache = new Map<string, Verdict>();
    rememberVerdicts(cache, batch, [
      { line: 2, labCode: "A-2", status: "update", changes: {} },
      { line: 3, labCode: "A-3", status: "invalid", changes: {}, field: "ni" },
    ]);
    expect(cache.get("A-3\tx")).toMatchObject({ status: "invalid", field: "ni" });
    expect(cache.get("A-2\t1.6")).not.toHaveProperty("line");
  });
});

describe("the sheet's count", () => {
  const rows: SheetRow[] = [
    { sampleIdent: "A-1", ni: "1.5" },
    { sampleIdent: "A-2", ni: "x" },
    { sampleIdent: "NOPE", ni: "1" },
    { sampleIdent: "A-4", ni: "2" },
    {},
  ];
  const cache = new Map<string, Verdict>([
    ["A-1\t1.5", { labCode: "A-1", status: "update", changes: {}, overwrites: [{ field: "ni", from: 1, to: 1.5 }] }],
    ["A-2\tx", { labCode: "A-2", status: "invalid", changes: {} }],
    ["NOPE\t1", { labCode: "NOPE", status: "unknown", changes: {} }],
  ]);

  it("waits until every filled row has a verdict", () => {
    expect(progressOf(rows, KEYS, cache)).toEqual({ filled: 4, checked: 3, summary: null });
  });

  it("is counted as the import counts it", () => {
    const all = new Map(cache).set("A-4\t2", { labCode: "A-4", status: "unchanged", changes: {} });
    expect(progressOf(rows, KEYS, all).summary).toEqual({
      total: 4,
      update: 1,
      create: 0,
      control: 0,
      unchanged: 1,
      unknown: 1,
      invalid: 1,
      overwrite: 1,
      duplicate: 0,
      blocked: 0,
    });
  });

  it("counts apart the look-alikes nothing lets through: a barging sub-sample's", () => {
    const alike = new Map(cache)
      .set("A-1	1.5", { labCode: "A-1", status: "update", changes: {}, duplicateOf: ["B-1"], noDuplicate: true })
      .set("A-4	2", { labCode: "A-4", status: "update", changes: {}, duplicateOf: ["B-1"] });
    expect(progressOf(rows, KEYS, alike).summary).toMatchObject({ duplicate: 2, blocked: 1 });
  });

  it("counts new control readings apart from new sub-samples", () => {
    const readings = new Map(cache)
      .set("A-2	x", { labCode: "A-2", status: "create", changes: {} })
      .set("A-4	2", { labCode: "A-4", status: "create", changes: {}, control: true });
    expect(progressOf(rows, KEYS, readings).summary).toMatchObject({ create: 2, control: 1 });
  });

  it("forgets verdicts for text no longer on the sheet", () => {
    const stale = new Map(cache).set("GONE\t9", { labCode: "GONE", status: "update", changes: {} });
    pruneVerdicts(stale, rows, KEYS);
    expect(stale.has("GONE\t9")).toBe(false);
    expect(stale.size).toBe(3);
  });
});

describe("rows with the same results", () => {
  // The other results, the same on every row: only Ni tells them apart.
  const REST = { fe: "27.85", co: "0.092", sio2: "23.34", mgo: "4.86", cao: "0.114", al2o3: "11.96" };
  const MAIN_KEYS = ["sampleIdent", "ni", ...Object.keys(REST)];
  const rows: SheetRow[] = [
    { sampleIdent: "A-1", ni: "1,86", ...REST },
    { sampleIdent: "A-2", ni: "1.860", ...REST },
    { sampleIdent: "A-3", ni: "1.5", ...REST },
    { sampleIdent: "NOPE", ni: "1.86", ...REST },
    // Ni alike, but the rest of the row differs: not the same results.
    { sampleIdent: "A-5", ni: "1.86" },
  ];
  const verdicts: [string, Verdict["status"]][] = [
    ["A-1", "update"],
    ["A-2", "create"],
    ["A-3", "update"],
    ["NOPE", "unknown"],
    ["A-5", "update"],
  ];
  const cache = new Map<string, Verdict>(
    verdicts.map(([labCode, status], index) => [lineOf(rows[index], MAIN_KEYS), { labCode, status, changes: {} }])
  );
  const KEYS = MAIN_KEYS;

  it("are found across the whole sheet, comma decimals and all, among the rows to be written", () => {
    const duplicates = sheetDuplicates(rows, KEYS, cache);
    expect(duplicates.get(rows[0])).toEqual([2]);
    expect(duplicates.get(rows[1])).toEqual([1]);
    expect(duplicates.has(rows[2])).toBe(false);
    // Not found, so nothing of it is written.
    expect(duplicates.has(rows[3])).toBe(false);
    expect(duplicates.has(rows[4])).toBe(false);
  });

  it("are no fault in a control reading, which is meant to read the same every time", () => {
    const readings = new Map(cache)
      .set(lineOf(rows[0], KEYS), { labCode: "A-1", status: "create", changes: {}, control: true })
      .set(lineOf(rows[1], KEYS), { labCode: "A-2", status: "create", changes: {}, control: true });
    expect(sheetDuplicates(rows, KEYS, readings).size).toBe(0);
  });

  it("are counted, and so is a row that reads like a stored sample", () => {
    const stored = new Map(cache).set(lineOf(rows[2], KEYS), {
      labCode: "A-3",
      status: "update",
      changes: {},
      duplicateOf: ["MOL B7/1.1"],
    });
    expect(progressOf(rows, KEYS, stored, sheetDuplicates(rows, KEYS, stored)).summary?.duplicate).toBe(3);
  });
});
