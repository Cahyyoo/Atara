import { describe, expect, it } from "vitest";
import { INSTRUMENT_FIELDS } from "@/modules/lab/lib/records/assay";
import { BARGING_SUB_CODES } from "@/modules/lab/lib/samples/barging-subs";
import { formatInstrument } from "@/modules/lab/components/shared/lab-records-table/columns";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

const FINISHED = INSTRUMENT_FIELDS.find((field) => field.key === "measurementFinished")!;

/** A barging title, its subs measured at the times given here. */
function title(times: Partial<Record<string, string>>): LabRecordListItemDTO {
  return {
    measurementFinished: null,
    subs: BARGING_SUB_CODES.map((subCode) => ({ subCode, measurementFinished: times[subCode] ?? null })),
  } as unknown as LabRecordListItemDTO;
}

describe("the Measurement Finished cell of a barging title", () => {
  it("shows its first default sub's time, on the lab's clock", () => {
    // 13:19 UTC is 21:19 WITA.
    expect(formatInstrument(title({ "1": "2026-11-02T13:19:00.000Z", "2": "2026-11-02T13:25:00.000Z" }), FINISHED)).toBe(
      "2026-11-02 21:19"
    );
  });

  it("is a dash while none of its subs is measured", () => {
    expect(formatInstrument(title({}), FINISHED)).toBe("—");
  });
});
