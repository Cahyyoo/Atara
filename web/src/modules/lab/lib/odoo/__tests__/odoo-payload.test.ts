import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { toOdooRow, type OdooRecordSource } from "@/modules/lab/lib/odoo/odoo-payload";

/** A lab record as Odoo's atara_upsert takes it, without a database. */

const d = (value: string) => new Prisma.Decimal(value);

function record(overrides: Partial<OdooRecordSource> = {}): OdooRecordSource {
  const none = Object.fromEntries(
    ["ni", "fe", "co", "sio2", "mgo", "cao", "al2o3", "cr", "fe2o3", "cr2o3", "mno", "na2o", "p2o5", "tio2", "s", "co2", "zn", "sum"].map(
      (element) => [element, null]
    )
  );
  return {
    ...none,
    id: "rec1",
    labCode: "SPR.2026.11.25.001",
    shiftDate: new Date("2026-11-25T00:00:00Z"),
    sequence: 1,
    parentId: null,
    subCode: null,
    sampleIdent: "MOL-BRG01-001",
    bargingNo: "BRG01",
    sequenceNo: "3",
    sampleNo: 1,
    sackCount: 12,
    measurementMethod: null,
    solutionId: null,
    measurementFinished: new Date("2026-11-25T08:30:15.123Z"),
    xrayInstrument: "S2 PUMA",
    wp: d("10.00"),
    w0: d("110.00"),
    wd: d("80.00"),
    remarks: null,
    updatedAt: new Date("2026-11-25T09:00:00Z"),
    sample: { sampleCode: "SMP-001", status: "IN_PROGRESS", deletedAt: null },
    parent: null,
    place: { code: "MOL" },
    rockType: null,
    nonProd: null,
    pit: { code: "P1" },
    sir: null,
    ...overrides,
  } as OdooRecordSource;
}

describe("a lab record for Odoo", () => {
  it("carries the identity as codes, the results as numbers, and MC worked out", () => {
    const row = toOdooRow(record({ ni: d("1.2345678901"), fe: d("15.5") }));
    expect(row).toMatchObject({
      atara_id: "rec1",
      parent_atara_id: null,
      lab_code: "SPR.2026.11.25.001",
      sample_code: "SMP-001",
      sample_status: "in_progress",
      shift_date: "2026-11-25",
      place_code: "MOL",
      pit_code: "P1",
      rock_type_code: null,
      ni: 1.2345678901,
      fe: 15.5,
      co: null,
      mc_wp: 10,
      mc_w0: 110,
      mc_wd: 80,
      mc: 30,
      measurement_finished: "2026-11-25 08:30:15",
      atara_updated_at: "2026-11-25 09:00:00",
      active: true,
    });
  });

  it("sends the sample number as a number, and none where the lab wrote text", () => {
    expect(toOdooRow(record({ sequenceNo: "919" })).sequence_no).toBe(919);
    expect(toOdooRow(record({ sequenceNo: "A12" })).sequence_no).toBeNull();
    expect(toOdooRow(record({ sequenceNo: null })).sequence_no).toBeNull();
  });

  it("gives a sub-sample its parent's sample and a link to the parent", () => {
    const row = toOdooRow(
      record({
        id: "sub1",
        parentId: "rec1",
        subCode: "-20",
        sample: null,
        parent: { sample: { sampleCode: "SMP-001", status: "COMPLETED", deletedAt: null } },
      })
    );
    expect(row).toMatchObject({ atara_id: "sub1", parent_atara_id: "rec1", sub_code: "-20", sample_code: "SMP-001", sample_status: "completed" });
  });

  it("archives a removed sample, and its sub-samples with it", () => {
    const deletedAt = new Date();
    expect(toOdooRow(record({ sample: { sampleCode: "S", status: "PENDING", deletedAt } })).active).toBe(false);
    expect(toOdooRow(record({ sample: null, parentId: "p", parent: { sample: { sampleCode: "S", status: "PENDING", deletedAt } } })).active).toBe(false);
  });

  it("leaves MC empty until all three weights are in", () => {
    expect(toOdooRow(record({ wd: null })).mc).toBeNull();
  });
});
