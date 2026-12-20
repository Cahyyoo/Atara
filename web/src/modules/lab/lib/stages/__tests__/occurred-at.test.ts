import { describe, expect, it } from "vitest";
import { settleOccurredAt } from "@/modules/lab/lib/stages/occurred-at";

const now = new Date("2026-12-18T05:00:00.000Z");
const at = (iso: string) => new Date(iso);

describe("settleOccurredAt", () => {
  it("is now when nothing is claimed", () => {
    expect(settleOccurredAt(undefined, null, now)).toEqual(now);
    expect(settleOccurredAt(new Date("nope"), null, now)).toEqual(now);
  });

  it("keeps a past time the phone recorded", () => {
    expect(settleOccurredAt(at("2026-12-18T01:00:00.000Z"), null, now)).toEqual(at("2026-12-18T01:00:00.000Z"));
  });

  it("does not believe a clock running far ahead, and trims a little drift", () => {
    expect(settleOccurredAt(at("2026-12-18T06:00:00.000Z"), null, now)).toEqual(now);
    expect(settleOccurredAt(at("2026-12-18T05:02:00.000Z"), null, now)).toEqual(now);
  });

  it("never dates a move before the sample's latest log", () => {
    const latest = at("2026-12-18T02:00:00.000Z");
    expect(settleOccurredAt(at("2026-12-18T01:00:00.000Z"), latest, now)).toEqual(at("2026-12-18T02:00:01.000Z"));
    expect(settleOccurredAt(at("2026-12-18T03:00:00.000Z"), latest, now)).toEqual(at("2026-12-18T03:00:00.000Z"));
  });
});
