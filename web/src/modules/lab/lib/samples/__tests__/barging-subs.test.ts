import { describe, expect, it } from "vitest";
import {
  BARGING_SUB_CODES,
  bargingGroupOf,
  bargingMeasuredAt,
  compareSubCodes,
  isBargingCodeOutOfRange,
  isBargingTitle,
  numberBargingKeys,
} from "@/modules/lab/lib/samples/barging-subs";

describe("a barging sample's sub-samples", () => {
  it("are nine, three under each heading, in the lab's order", () => {
    expect(BARGING_SUB_CODES).toEqual(["1", "2", "3", "ORI-1", "ORI-2", "ORI-3", "MC-1", "MC-2", "MC-3"]);
  });

  it("stand under the heading their code names; any other sub under none", () => {
    expect(bargingGroupOf("ORI-2")).toBe("ORI");
    expect(bargingGroupOf("1")).toBe("DEFAULT");
    for (const code of ["200", "4", "DEFAULT", "DEFAULT-1", "-20", "ORI-4", "REP", null, undefined]) {
      expect(bargingGroupOf(code)).toBeNull();
    }
  });

  it("are listed in that order, the sample's other subs after them", () => {
    const codes = ["80", "MC-1", "ORI-1", "-20", "2", "1"];
    expect([...codes].sort(compareSubCodes)).toEqual(["1", "2", "ORI-1", "MC-1", "-20", "80"]);
  });

  it("make the sample they hang under a title", () => {
    expect(isBargingTitle({ subs: [{ subCode: "-20" }, { subCode: "MC-3" }] })).toBe(true);
    expect(isBargingTitle({ subs: [{ subCode: "-20" }, { subCode: "200" }] })).toBe(false);
    // A sub called (1) may be any sample's: the ORI and MC ones tell a barging sample.
    expect(isBargingTitle({ subs: [{ subCode: "1" }, { subCode: "2" }] })).toBe(false);
    expect(isBargingTitle({})).toBe(false);
  });
});

describe("when a barging title counts as measured", () => {
  // The nine, each measured at the time given here (null: not yet).
  const title = (times: Partial<Record<string, string>>) => ({
    subs: BARGING_SUB_CODES.map((subCode) => ({ subCode, measurementFinished: times[subCode] ?? null })),
  });

  it("is its first default sub's time, then the next one's", () => {
    expect(bargingMeasuredAt(title({ "1": "T1", "2": "T2", "ORI-1": "TO" }))).toBe("T1");
    expect(bargingMeasuredAt(title({ "2": "T2", "3": "T3", "ORI-1": "TO" }))).toBe("T2");
  });

  it("falls back to ORI, then to MC", () => {
    expect(bargingMeasuredAt(title({ "ORI-2": "TO", "MC-1": "TM" }))).toBe("TO");
    expect(bargingMeasuredAt(title({ "MC-3": "TM" }))).toBe("TM");
  });

  it("is none when no sub is measured, or the sample is no barging one", () => {
    expect(bargingMeasuredAt(title({}))).toBeNull();
    expect(bargingMeasuredAt({ subs: [{ subCode: "1", measurementFinished: "T1" }] })).toBeNull();
    expect(bargingMeasuredAt({})).toBeNull();
  });
});

describe("the instrument's sheet, which names the three of a kind alike", () => {
  const ID = "MOL BG/936/44";

  it("has them numbered in the order they come", () => {
    const sheet = ["Default", "Default", "Default", "ORI", "ORI", "ORI", "MC", "MC", "MC"].map((code) => `${ID} (${code})`);
    expect(numberBargingKeys(sheet)).toEqual(BARGING_SUB_CODES.map((code) => `${ID} (${code})`));
  });

  it("reads the defaults' old names, and keeps a number written alone", () => {
    expect(numberBargingKeys([`${ID} (DEFAULT-2)`, `${ID} (DEFAULT)`, `${ID} (1)`, `${ID} (Default)`])).toEqual([
      `${ID} (2)`,
      `${ID} (3)`,
      `${ID} (1)`,
      `${ID} (DEFAULT-4)`,
    ]);
    expect(isBargingCodeOutOfRange("DEFAULT-4")).toBe(true);
    expect(isBargingCodeOutOfRange("4")).toBe(false);
    // Any other numbered sub stays its own, and takes no default's place.
    expect(numberBargingKeys([`${ID} (200)`, `${ID} (DEFAULT)`])).toEqual([`${ID} (200)`, `${ID} (1)`]);
  });

  it("is the same read again, and keeps a number written by hand", () => {
    const once = numberBargingKeys([`${ID} (ORI)`, `${ID} (ORI-1)`, `${ID} (ORI)`]);
    expect(once).toEqual([`${ID} (ORI-2)`, `${ID} (ORI-1)`, `${ID} (ORI-3)`]);
    expect(numberBargingKeys(once)).toEqual(once);
  });

  it("counts each sample on its own, however its id is written", () => {
    expect(numberBargingKeys([`${ID} (MC)`, "MOL LIM BG 3/A4/1 (MC)", "mol/bg/936/44 ( mc )"])).toEqual([
      `${ID} (MC-1)`,
      "MOL LIM BG 3/A4/1 (MC-1)",
      "mol/bg/936/44 (MC-2)",
    ]);
  });

  it("gives a fourth its own number, which is none of the nine", () => {
    const four = numberBargingKeys(Array.from({ length: 4 }, () => `${ID} (ORI)`));
    expect(four[3]).toBe(`${ID} (ORI-4)`);
    expect(isBargingCodeOutOfRange("ORI-4")).toBe(true);
    expect(isBargingCodeOutOfRange("ORI")).toBe(true);
    for (const code of ["ORI-3", "-20", "200", "MCX"]) expect(isBargingCodeOutOfRange(code)).toBe(false);
  });

  it("numbers a barging sample with no place in its id", () => {
    expect(numberBargingKeys(["BG/936/44 (ORI)", "BG/936/44 (ORI)", "LIM BG/936/44 (MC)"])).toEqual([
      "BG/936/44 (ORI-1)",
      "BG/936/44 (ORI-2)",
      "LIM BG/936/44 (MC-1)",
    ]);
  });

  it("numbers Lab Codes too, which carry no BG, each code on its own", () => {
    const code = "SPR.QLAB.20261212.008";
    const keys = [`${code} (Default)`, `${code} (DEFAULT)`, `${code} (DEFAULT)`, `${code} (ORI)`, `${code} (-20)`, code];
    expect(numberBargingKeys(keys, { anyBase: true })).toEqual([
      `${code} (1)`,
      `${code} (2)`,
      `${code} (3)`,
      `${code} (ORI-1)`,
      `${code} (-20)`,
      code,
    ]);
    // Read as Sample IDs, the same keys name no barging sample.
    expect(numberBargingKeys(keys)).toEqual(keys);
  });

  it("leaves every other id alone: another sub's code, another sample's, none at all", () => {
    const others = [`${ID} (200)`, `${ID} (200)`, `${ID} (-20)`, ID, "LAM SAP S4/B24/3475.3 (MC)", "LAM SAP 4/BG/24/1 (ORI)", "", "MC"];
    expect(numberBargingKeys(others)).toEqual(others);
  });
});
