import { describe, expect, it } from "vitest";
import { BARGING_SUB_CODES, bargingGroupOf, compareSubCodes, isBargingTitle } from "@/modules/lab/lib/samples/barging-subs";

describe("a barging sample's sub-samples", () => {
  it("are nine, three under each heading, in the lab's order", () => {
    expect(BARGING_SUB_CODES).toEqual(["200-1", "200-2", "200-3", "ORI-1", "ORI-2", "ORI-3", "MC-1", "MC-2", "MC-3"]);
  });

  it("stand under the heading their code names; any other sub under none", () => {
    expect(bargingGroupOf("ORI-2")).toBe("ORI");
    expect(bargingGroupOf("200-1")).toBe("200");
    for (const code of ["200", "-20", "ORI-4", "REP", null, undefined]) expect(bargingGroupOf(code)).toBeNull();
  });

  it("are listed in that order, the sample's other subs after them", () => {
    const codes = ["80", "MC-1", "ORI-1", "-20", "200-2", "200-1"];
    expect([...codes].sort(compareSubCodes)).toEqual(["200-1", "200-2", "ORI-1", "MC-1", "-20", "80"]);
  });

  it("make the sample they hang under a title", () => {
    expect(isBargingTitle({ subs: [{ subCode: "-20" }, { subCode: "MC-3" }] })).toBe(true);
    expect(isBargingTitle({ subs: [{ subCode: "-20" }, { subCode: "200" }] })).toBe(false);
    expect(isBargingTitle({})).toBe(false);
  });
});
