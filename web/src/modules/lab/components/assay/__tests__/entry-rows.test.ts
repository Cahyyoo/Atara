import { describe, expect, it } from "vitest";
import { rowsByIdent } from "@/modules/lab/components/assay/entry-rows";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

/** A grid row by the two codes a pasted block can name it by. */
function row(labCode: string, sampleIdent: string | null, identHidden = false) {
  return { labCode, sampleIdent, sackCount: null, identHidden } as unknown as LabRecordListItemDTO;
}

describe("rowsByIdent", () => {
  it("finds a row by its Sample ID or by its Lab Code", () => {
    const rows = [row("SPR.QLAB.20261216.001", "MOL/A4/42/919.3"), row("SPR.QLAB.20261216.002", "MOL/A4/42/919.4")];
    expect(rowsByIdent(rows, ["MOL A4/42/919.4", "spr.qlab.20261216.001", "nothing"])).toEqual([1, 0, null]);
  });

  it("matches only by Lab Code where the Sample ID is withheld, never in order", () => {
    const rows = [row("SPR.QLAB.20261216.001", null, true), row("SPR.QLAB.20261216.002", null, true)];
    expect(rowsByIdent(rows, ["SPR.QLAB.20261216.002"])).toEqual([1]);
    // A block keyed by Sample ID lands nowhere rather than row after row.
    expect(rowsByIdent(rows, ["MOL/A4/42/919.3", "MOL/A4/42/919.4"])).toEqual([null, null]);
    expect(rowsByIdent([row("", null, true)], ["MOL/A4/42/919.3"])).toEqual([null]);
  });

  it("leaves a block to land in order when no row has either code", () => {
    expect(rowsByIdent([row("", null)], ["MOL/A4/42/919.3"])).toBeNull();
  });
});
