import { describe, expect, it } from "vitest";
import { spreadPaste } from "@/modules/lab/lib/records/sheet-paste";

/**
 * A copied block landing in the result grids as it would in another sheet.
 * Reading the clipboard and writing it back is core's (clipboard-block.test.ts).
 */

const VISIBLE = ["ni", "fe", "co", "sio2"];
const KNOWN = [...VISIBLE, "mgo", "measurementFinished", "remarks", "sampleIdent"];
const at = (writes: { row: number; key: string; value: string }[]) =>
  Object.fromEntries(writes.map((write) => [`${write.row}:${write.key}`, write.value]));

describe("a block pasted into the grid", () => {
  it("is laid down from the box it was pasted in, across the columns on screen", () => {
    const result = spreadPaste("1.86\t42.2\n1.90\t41.0", { visible: VISIBLE, known: KNOWN, start: { row: 2, col: 1 } });
    expect(at(result.writes)).toEqual({ "2:fe": "1.86", "2:co": "42.2", "3:fe": "1.90", "3:co": "41.0" });
    expect(result.rowsNeeded).toBe(4);
  });

  it("is matched by name when it brings its header, whatever the sheet's order", () => {
    const result = spreadPaste("Fe\tSample ID\tNi\tMgO\n42.2\tNKL-1\t1,86\t20", {
      visible: VISIBLE,
      known: KNOWN,
      start: { row: 0, col: 3 },
    });
    expect(at(result.writes)).toEqual({ "0:fe": "42.2", "0:sampleIdent": "NKL-1", "0:ni": "1,86", "0:mgo": "20" });
    // MgO was not on screen, and must be shown before it is saved unseen.
    expect(result.hiddenFilled.sort()).toEqual(["mgo", "sampleIdent"]);
  });

  it("leaves a box alone where the block has a gap", () => {
    const result = spreadPaste("1.86\t\t3.1", { visible: VISIBLE, known: KNOWN, start: { row: 0, col: 0 } });
    expect(at(result.writes)).toEqual({ "0:ni": "1.86", "0:co": "3.1" });
  });

  it("drops what falls off the right edge, and counts what falls off the bottom", () => {
    const result = spreadPaste("1\t2\t3\n4\t5\t6\n7\t8\t9", {
      visible: VISIBLE,
      known: KNOWN,
      start: { row: 1, col: 2 },
      rowCount: 2,
    });
    expect(at(result.writes)).toEqual({ "1:co": "1", "1:sio2": "2" });
    expect(result.extraRows).toBe(2);
  });

  it("reads the sheet's date into what a date-time box holds", () => {
    const result = spreadPaste("Measurement Finished\tNi\n2026-03-16 10:34\t1.2", {
      visible: VISIBLE,
      known: KNOWN,
      start: { row: 0, col: 0 },
    });
    expect(at(result.writes)["0:measurementFinished"]).toBe("2026-03-16T10:34");
  });

  it("reads a block straight out of the instrument's export by the export's order", () => {
    // No header, and it opens with the time measured: pasted into Ni, the date
    // must not land in the Ni box.
    const result = spreadPaste("2026-03-16 10:34	1.86	42.2", {
      visible: VISIBLE,
      known: KNOWN,
      start: { row: 0, col: 0 },
    });
    expect(at(result.writes)).toEqual({ "0:measurementFinished": "2026-03-16T10:34", "0:ni": "1.86", "0:fe": "42.2" });
    expect(result.hiddenFilled).toEqual(["measurementFinished"]);
  });

  it("reads the export's row by its order when it is pasted into the date box itself", () => {
    // The date box sits after the numbers on screen; laid across from there,
    // Ni and Fe would have had nowhere to go.
    const target = { visible: [...VISIBLE, "measurementFinished"], known: KNOWN, start: { row: 0, col: 4 } };
    const row = spreadPaste("11/2/2026 11:16\t1.35\t13.33", target);
    expect(at(row.writes)).toEqual({ "0:measurementFinished": "2026-11-02T11:16", "0:ni": "1.35", "0:fe": "13.33" });

    const column = spreadPaste("11/2/2026 11:16\n11/2/2026 11:24", target);
    expect(at(column.writes)).toEqual({ "0:measurementFinished": "2026-11-02T11:16", "1:measurementFinished": "2026-11-02T11:24" });
  });

  it("keeps a date as the sheet wrote it, for a grid whose date box is text", () => {
    const result = spreadPaste("9/1/2026 8:54	1.86", {
      visible: ["measurementFinished", "ni"],
      known: KNOWN,
      start: { row: 0, col: 0 },
      rawDates: true,
    });
    expect(at(result.writes)).toEqual({ "0:measurementFinished": "9/1/2026 8:54", "0:ni": "1.86" });
  });

  it("fills a selected rectangle with one copied value", () => {
    const result = spreadPaste("0.5", {
      visible: VISIBLE,
      known: KNOWN,
      start: { row: 0, col: 0 },
      range: { top: 0, left: 1, bottom: 2, right: 2 },
    });
    expect(result.writes).toHaveLength(6);
    expect(new Set(result.writes.map((write) => write.value))).toEqual(new Set(["0.5"]));
  });
});

describe("a block that names its samples, pasted where the rows are samples", () => {
  // Row 0 is B, row 1 is A.
  const rowOf = (idents: readonly string[]) => idents.map((ident) => ({ B: 0, A: 1 })[ident] ?? null);
  const target = { visible: VISIBLE, known: ["measurementFinished", ...VISIBLE], start: { row: 0, col: 0 }, rowCount: 2, rowOf };

  it("puts the instrument's rows on the samples they name, not one after the other", () => {
    const result = spreadPaste("A\t9/11/2026 14:04\t1.14\t43.81\nB\t9/11/2026 14:09\t1.16\t43.5\nC\t9/11/2026 14:10\t9\t9", target);
    expect(at(result.writes)).toMatchObject({ "1:ni": "1.14", "1:fe": "43.81", "0:ni": "1.16", "0:fe": "43.5" });
    expect(result.writes.some((write) => write.value === "9" || write.key === "sampleIdent")).toBe(false);
    expect(result.extraRows).toBe(1);
  });

  it("does the same when the block brings its header", () => {
    const result = spreadPaste("Ni\tSample ID\n1.14\tA\n1.16\tB", target);
    expect(at(result.writes)).toEqual({ "1:ni": "1.14", "0:ni": "1.16" });
  });

  it("goes row by row when the rows have no Sample ID to go by", () => {
    const result = spreadPaste("A\t9/11/2026 14:04\t1.14\nB\t9/11/2026 14:09\t1.16", { ...target, rowOf: () => null });
    expect(at(result.writes)).toMatchObject({ "0:ni": "1.14", "1:ni": "1.16" });
  });
});
