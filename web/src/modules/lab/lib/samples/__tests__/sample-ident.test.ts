import { describe, expect, it } from "vitest";

import {
  composeSampleIdent,
  duplicateIdents,
  isRepeatableIdent,
  normalizeSampleKey,
  sampleIdentForms,
  searchIdentForms,
  legacyKeyReadings,
  plainNumber,
  type SampleIdentParts,
} from "@/modules/lab/lib/samples/sample-ident";

/** A complete production sample, as the form would hand it over. */
const COMPLETE: SampleIdentParts = {
  place: "MOL",
  rockType: "LIM",
  nonProd: null,
  sir: "3",
  pit: "A4",
  bargingNo: "42",
  sequenceNo: 919,
  sampleNo: 3,
  sackCount: 12,
};

describe("composeSampleIdent", () => {
  it("builds the shape the lab writes on the sheet, without a letter before the sir, pit or barging run", () => {
    expect(composeSampleIdent({ ...COMPLETE, nonProd: "TP" })).toBe(
      "MOL LIM TP 3/A4/42/919.3/12"
    );
  });

  it("drops the non-production segment on an ordinary sample", () => {
    // This is the form on the attached sheet: no code, and no double space
    // where it would have been.
    expect(composeSampleIdent(COMPLETE)).toBe("MOL LIM 3/A4/42/919.3/12");
  });

  it("treats an empty non-production code the same as none", () => {
    expect(composeSampleIdent({ ...COMPLETE, nonProd: "   " })).toBe(
      "MOL LIM 3/A4/42/919.3/12"
    );
  });

  it("accepts the barging run with or without a B in front, and writes it without", () => {
    // Preparators write B.48, B48 or 48 depending on where they copied it from.
    for (const written of ["B.42", "B42", "42", "b.42"]) {
      expect(composeSampleIdent({ ...COMPLETE, bargingNo: written })).toBe(
        "MOL LIM 3/A4/42/919.3/12"
      );
    }
  });

  // The barging run is the one free-text part, so it is the one that could
  // carry a separator of its own into an id that has two of them.
  it("keeps a separator typed inside the barging run out of the id", () => {
    for (const written of ["B 42", "B/42", "4 2", "4/2"]) {
      expect(composeSampleIdent({ ...COMPLETE, bargingNo: written }), written).toBe(
        "MOL LIM 3/A4/42/919.3/12"
      );
    }
  });

  it("upper-cases and trims what was typed", () => {
    expect(
      composeSampleIdent({ ...COMPLETE, place: " mol ", rockType: "lim", pit: "a4" })
    ).toBe("MOL LIM 3/A4/42/919.3/12");
  });

  it("keeps a zero, which is a real number here", () => {
    expect(composeSampleIdent({ ...COMPLETE, sackCount: 0 })).toBe(
      "MOL LIM 3/A4/42/919.3/0"
    );
  });

  it("leaves out whichever part is missing and closes up around it", () => {
    const withoutEach: [keyof SampleIdentParts, string][] = [
      ["rockType", "MOL 3/A4/42/919.3/12"],
      ["sir", "MOL LIM/A4/42/919.3/12"],
      ["pit", "MOL LIM 3/42/919.3/12"],
      ["bargingNo", "MOL LIM 3/A4/919.3/12"],
      ["sackCount", "MOL LIM 3/A4/42/919.3"],
    ];

    for (const [field, expected] of withoutEach) {
      expect(composeSampleIdent({ ...COMPLETE, [field]: null }), `without ${field}`).toBe(
        expected
      );
    }
  });

  it("does without a place, so long as one of the other four is known", () => {
    expect(composeSampleIdent({ ...COMPLETE, place: null })).toBe("LIM 3/A4/42/919.3/12");
    const rest = { place: "  ", sequenceNo: 919 };
    expect(composeSampleIdent({ ...rest, rockType: "lim" })).toBe("LIM/919");
    expect(composeSampleIdent({ ...rest, nonProd: "BG" })).toBe("BG/919");
    expect(composeSampleIdent({ ...rest, sir: "3" })).toBe("3/919");
    expect(composeSampleIdent({ ...rest, pit: "A4" })).toBe("A4/919");
    expect(composeSampleIdent({ pit: "A4" })).toBe("A4");
  });

  it("composes nothing without any of the five, however much else is known", () => {
    expect(composeSampleIdent({ bargingNo: "42", sequenceNo: 919, sampleNo: 3, sackCount: 12 })).toBeNull();
    expect(composeSampleIdent({ ...COMPLETE, place: null, rockType: " ", sir: "", pit: null })).toBeNull();
  });

  it("takes a sample number written as text, without what separates parts", () => {
    expect(composeSampleIdent({ ...COMPLETE, sequenceNo: "919" })).toBe("MOL LIM 3/A4/42/919.3/12");
    expect(composeSampleIdent({ ...COMPLETE, sequenceNo: "a12-b" })).toBe("MOL LIM 3/A4/42/A12-B.3/12");
    expect(composeSampleIdent({ ...COMPLETE, sequenceNo: " a 1/2 (x) ", sampleNo: null })).toBe("MOL LIM 3/A4/42/A12X/12");
    for (const blank of ["", "  ", "/", "()"]) {
      expect(composeSampleIdent({ ...COMPLETE, sequenceNo: blank }), blank).toBe("MOL LIM 3/A4/42/3/12");
    }
  });

  it("composes nothing at all from an empty identity", () => {
    expect(composeSampleIdent({})).toBeNull();
  });

  it("gives a sample known only by its place an id all the same", () => {
    expect(composeSampleIdent({ place: "MOL" })).toBe("MOL");
  });

  it("writes whichever running number is known, and joins them when both are", () => {
    const base = { place: "MOL" };
    expect(composeSampleIdent({ ...base, sequenceNo: 919 })).toBe("MOL/919");
    expect(composeSampleIdent({ ...base, sampleNo: 3 })).toBe("MOL/3");
    expect(composeSampleIdent({ ...base, sequenceNo: 919, sampleNo: 3 })).toBe("MOL/919.3");
  });

  // "0" is falsy, so filtering the segments for truthiness would drop the sack
  // count and say nothing about it.
  it("keeps a zero sack count as its own segment", () => {
    expect(composeSampleIdent({ place: "MOL", sackCount: 0 })).toBe("MOL/0");
  });

  it("treats a blank string as missing rather than as a segment", () => {
    expect(composeSampleIdent({ ...COMPLETE, pit: "  " })).toBe("MOL LIM 3/42/919.3/12");
  });
});

describe("duplicateIdents", () => {
  it("names an id that appears twice, once", () => {
    expect(duplicateIdents(["A/1", "A/2", "A/1", "A/1"])).toEqual(["A/1"]);
  });

  it("finds nothing in a list where every id differs", () => {
    expect(duplicateIdents(["A/1", "A/2", "A/3"])).toEqual([]);
  });

  /**
   * The reason this takes nulls at all. A barcode may be printed before the
   * barging run is known, so several blocks of one generate can compose no id;
   * treating those as clashing with each other would refuse an ordinary batch.
   */
  it("does not count two unidentified samples as a clash", () => {
    expect(duplicateIdents([null, null, "A/1", null])).toEqual([]);
  });

  it("returns them in the order they were first seen", () => {
    expect(duplicateIdents(["B/1", "A/1", "B/1", "A/1"])).toEqual(["B/1", "A/1"]);
  });

  it("does not count two BLANKs as a clash", () => {
    expect(duplicateIdents(["MOL BLANK/1", "MOL BLANK/1", "A/1", "A/1"])).toEqual(["A/1"]);
  });
});

describe("isRepeatableIdent", () => {
  it.each(["BLANK", "MOL BLANK", "MOL LIM BLANK/A4/42/919.3", "MOL LIM BLANK 3/A4/42", "blank (-20)"])(
    "lets %s repeat",
    (ident) => expect(isRepeatableIdent(ident)).toBe(true)
  );

  it.each(["MOL LIM 3/A4/42/919.3", "MOL LIM TP/A4", "BLANKET", "MOL LIM 3 4/BLANK"])("keeps %s to one sample", (ident) =>
    expect(isRepeatableIdent(ident)).toBe(false)
  );
});

describe("sampleIdentForms", () => {
  it("gives a key of one segment the one shape it can have", () => {
    expect(sampleIdentForms("MOL")).toEqual(["MOL"]);
  });

  // The key cannot say whether "919.3" is a rock type or the running number,
  // so both shapes are asked for and the column settles it.
  it("offers both shapes of a two-segment key", () => {
    expect(sampleIdentForms("MOL/919.3")).toEqual(["MOL/919.3", "MOL 919.3"]);
  });

  it("walks the space/slash boundary along, the key itself first", () => {
    expect(sampleIdentForms("LAM/SAP/S4/B24/3475.3")).toEqual([
      "LAM/SAP/S4/B24/3475.3",
      "LAM SAP/S4/B24/3475.3",
      "LAM SAP S4/B24/3475.3",
      "LAM SAP S4 B24/3475.3",
    ]);
  });

  // The group holds at most four parts, so at most three separators, however
  // long the rest of the id runs on.
  it("stops at three spaces", () => {
    expect(sampleIdentForms("MOL/LIM/TP/S3/PA4/B42/919.3/12")).toHaveLength(4);
    expect(sampleIdentForms("MOL/LIM/TP/S3/PA4/B42/919.3/12").at(-1)).toBe(
      "MOL LIM TP S3/PA4/B42/919.3/12"
    );
  });

  it("has nothing to say about an empty key", () => {
    expect(sampleIdentForms("")).toEqual([]);
  });
});

describe("searchIdentForms", () => {
  it("costs nothing extra for a term with no separator in it", () => {
    expect(searchIdentForms("MOL")).toEqual(["MOL"]);
    expect(searchIdentForms("3475.3")).toEqual(["3475.3"]);
  });

  it("keeps a sub-sample's bracket on the end of every form", () => {
    expect(searchIdentForms("lam/sap/s4 (-20)")).toEqual([
      "LAM/SAP/S4 (-20)",
      "LAM SAP/S4 (-20)",
      "LAM SAP S4 (-20)",
    ]);
  });

  /**
   * A fragment the key reading would mangle is only ever found raw, so the
   * term as typed is kept alongside the forms.
   */
  it("keeps the term as it was typed where the key reading moved it", () => {
    expect(searchIdentForms("(-20")).toEqual(["(-20"]);
    expect(searchIdentForms("lam/")).toEqual(["lam/", "LAM"]);
  });

  // Case is not a difference worth a second LIKE: the collation ignores it.
  it("does not repeat a term the forms already cover but for its case", () => {
    expect(searchIdentForms("lam sap")).toEqual(["LAM/SAP", "LAM SAP"]);
  });

  it("has nothing to say about an empty term", () => {
    expect(searchIdentForms("   ")).toEqual([]);
  });
});

describe("legacyKeyReadings", () => {
  it("drops the old letters before the sir, the pit and the barging run", () => {
    expect(legacyKeyReadings("LAM/AA/S1/PA199/B2/1.1/1")[0]).toBe("LAM/AA/1/A199/2/1.1/1");
    expect(legacyKeyReadings("MOL/SAP/SA4/PA11/B78/779.1")[0]).toBe("MOL/SAP/A4/A11/78/779.1");
  });

  it("reads whichever of the three the id carries", () => {
    expect(legacyKeyReadings("MOL/LIM/S3/B42/919.3")).toEqual(["MOL/LIM/3/42/919.3", "MOL/LIM/S3/42/919.3"]);
    expect(legacyKeyReadings("MOL/LIM/PA4/919.3/12")).toEqual(["MOL/LIM/A4/919.3/12"]);
    expect(legacyKeyReadings("MOL/LIM/S3/919.3")).toEqual(["MOL/LIM/3/919.3"]);
  });

  // With slashes throughout, an S in that place may be the sir's letter or the
  // first letter of a rock type: both readings, the sir first.
  it("offers a rock type starting with S as it is, too", () => {
    expect(legacyKeyReadings("MOL/SAP/PA4/919.3")).toEqual(["MOL/AP/A4/919.3", "MOL/SAP/A4/919.3"]);
  });

  it("reads nothing into a key with no number at its end", () => {
    expect(legacyKeyReadings("LAM/SAP")).toEqual([]);
    expect(legacyKeyReadings("LAM/SAP/S4")).toEqual([]);
  });

  it("has nothing to drop from an id composed without the letters", () => {
    expect(legacyKeyReadings("LAM/AA/1/A199/2/1.1/1")).toEqual([]);
    expect(legacyKeyReadings("MOL/919.3")).toEqual([]);
    expect(legacyKeyReadings("MOL")).toEqual([]);
  });

  it("is what a search for an id with the letters also asks for", () => {
    expect(searchIdentForms("LAM AA S1/PA199/B2/1.1")).toContain("LAM AA 1/A199/2/1.1");
  });
});

/**
 * The contract `resolvePastedKeys` leans on: whatever `composeSampleIdent`
 * writes, reading it as a key and asking for that key's forms gets the stored
 * id back. It is what makes narrowing by form a lookup rather than a guess,
 * and it fails loudly if a fifth group part or a new tail segment is ever
 * added without widening GROUP_SEPARATORS_MAX.
 */
describe("a composed id is always one of its key's forms", () => {
  const PARTS: SampleIdentParts = {
    place: "MOL",
    rockType: "LIM",
    nonProd: "TP",
    sir: "3",
    pit: "A4",
    bargingNo: "42",
    sequenceNo: 919,
    sampleNo: 3,
    sackCount: 12,
  };
  const OPTIONAL = [
    "place",
    "rockType",
    "nonProd",
    "sir",
    "pit",
    "bargingNo",
    "sequenceNo",
    "sampleNo",
    "sackCount",
  ] as const;
  /** Without any of these there is no id to check. */
  const NAMING = ["place", "rockType", "nonProd", "sir", "pit"] as const;

  it("holds for every combination of parts that can be left out", () => {
    // Every subset of the nine parts that leaves an id at all.
    for (let mask = 0; mask < 1 << OPTIONAL.length; mask += 1) {
      const parts: SampleIdentParts = { ...PARTS };
      for (const [index, field] of OPTIONAL.entries()) {
        if (mask & (1 << index)) parts[field] = null;
      }
      if (NAMING.every((field) => parts[field] === null)) continue;

      const ident = composeSampleIdent(parts);
      expect(ident, JSON.stringify(parts)).not.toBeNull();
      expect(sampleIdentForms(normalizeSampleKey(ident!).base), ident!).toContain(ident);
    }
  });
});

describe("plainNumber", () => {
  it("is the number where the text is one, and the text where it is not", () => {
    expect(["919", "0"].map(plainNumber)).toEqual([919, 0]);
    for (const text of ["A12", "007", "919.3", "-1", "", "12345678901"]) expect(plainNumber(text)).toBe(text);
    expect(plainNumber(null)).toBeNull();
  });
});
