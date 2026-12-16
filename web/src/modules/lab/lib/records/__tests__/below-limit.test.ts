import { describe, expect, it } from "vitest";
import {
  blankNiTooHigh,
  formatMarkedAssay,
  isBlankRecord,
  readBelowLimit,
  splitMarks,
  withMarks,
} from "@/modules/lab/lib/records/below-limit";
import { findOverwrites } from "@/modules/lab/lib/records/overwrite";
import { assayValue } from "@/modules/lab/lib/records/assay-duplicates";
import { updateLabRecordSchema } from "@/modules/lab/validation/records";

describe("a result below the detection limit", () => {
  it("reads the figure behind the <", () => {
    expect(readBelowLimit("<0.01")).toBe(0.01);
    expect(readBelowLimit("< 0,010")).toBe(0.01);
    expect(readBelowLimit("0.01")).toBeNull();
    expect(readBelowLimit("<abc")).toBeNull();
    expect(readBelowLimit("<-1")).toBeNull();
  });

  it("passes the schema as one spelling, within the same bounds as a number", () => {
    const parse = (ni: unknown) => updateLabRecordSchema.safeParse({ ni });
    expect(parse("<0.01").data?.ni).toBe("<0.01");
    expect(parse("< 0,010").data?.ni).toBe("<0.01");
    expect(parse(0.5).data?.ni).toBe(0.5);
    expect(parse("0.5").data?.ni).toBe(0.5);
    expect(parse("<200").success).toBe(false);
    expect(parse("abc").success).toBe(false);
    expect(updateLabRecordSchema.safeParse({ sum: "<0.5" }).data?.sum).toBe("<0.5");
  });

  it("spells a stored mark as <figure to compare against", () => {
    const record = { ni: 0.01, fe: 12.5, belowLimit: ["ni"] };
    expect(withMarks(record)).toEqual({ ni: "<0.01", fe: 12.5, belowLimit: ["ni"] });
    expect(withMarks({ ni: 0.01, belowLimit: null })).toEqual({ ni: 0.01, belowLimit: null });
  });

  it("writes the figure and keeps, adds or drops the mark", () => {
    expect(splitMarks({ ni: "<0.01", fe: 12 }, { belowLimit: ["co"] })).toEqual({
      ni: 0.01,
      fe: 12,
      belowLimit: ["ni", "co"],
    });
    expect(splitMarks({ ni: 0.02 }, { belowLimit: ["ni"] })).toEqual({ ni: 0.02, belowLimit: [] });
    expect(splitMarks({ ni: null }, { belowLimit: ["ni"] })).toEqual({ ni: null, belowLimit: [] });
    // Nothing assayed: the list is left as it is.
    expect(splitMarks({ remarks: "x" }, { belowLimit: ["ni"] })).toEqual({ remarks: "x" });
  });

  it("asks before a mark is added to or dropped from a stored result", () => {
    expect(findOverwrites({ ni: 0.01, belowLimit: ["ni"] }, { ni: "<0.01" })).toEqual([]);
    expect(findOverwrites({ ni: 0.01, belowLimit: ["ni"] }, { ni: 0.01 })).toHaveLength(1);
    expect(findOverwrites({ ni: 0.01, belowLimit: [] }, { ni: "<0.01" })).toHaveLength(1);
  });

  it("is compared for duplicates by its figure", () => {
    expect(assayValue("<0.01")).toBe(0.01);
  });

  it("shows the < when it has one", () => {
    expect(formatMarkedAssay(0.01, true, 2)).toBe("<0.01");
    expect(formatMarkedAssay(1.5, false, 2)).toBe("1.50");
  });
});

describe("a BLANK's Ni", () => {
  const blankSample = { sampleIdent: "MOL/LIM/BLANK/A4/42/919.3/12" };

  it("knows a BLANK by its control name or its Sample ID, sub-samples included", () => {
    expect(isBlankRecord({ controlIdent: "BLANK" })).toBe(true);
    expect(isBlankRecord(blankSample)).toBe(true);
    expect(isBlankRecord({ sampleIdent: "MOL/LIM/BLANK/A4/42/919.3/12 (-20)" })).toBe(true);
    expect(isBlankRecord({ controlIdent: "O184" })).toBe(false);
    expect(isBlankRecord({ sampleIdent: "MOL/LIM/TP/A4/42/919.3/12" })).toBe(false);
  });

  it("refuses more than 0.5, and allows 0.5 itself", () => {
    expect(blankNiTooHigh(blankSample, 0.5)).toBe(false);
    expect(blankNiTooHigh(blankSample, 0.51)).toBe(true);
    expect(blankNiTooHigh(blankSample, "0,6")).toBe(true);
    expect(blankNiTooHigh(blankSample, "<0.6")).toBe(true);
    expect(blankNiTooHigh(blankSample, null)).toBe(false);
    expect(blankNiTooHigh({ controlIdent: "BLANK" }, 0.7)).toBe(true);
    expect(blankNiTooHigh({ sampleIdent: "MOL/LIM/TP/A4/42/919.3/12" }, 1.8)).toBe(false);
  });
});
