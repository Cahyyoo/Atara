import type { Prisma } from "@prisma/client";
import { plainNumber } from "@/modules/lab/lib/samples/sample-ident";
import { moistureContent } from "@/modules/lab/lib/records/mc";

/**
 * A lab record as Odoo's stargate.atara.lab.record takes it (atara_upsert).
 * Pure, so what is sent can be checked without a database or a server.
 */

export const ODOO_ELEMENTS = [
  "ni", "fe", "co", "sio2", "mgo", "cao", "al2o3", "cr", "fe2o3",
  "cr2o3", "mno", "na2o", "p2o5", "tio2", "s", "co2", "zn", "sum",
] as const;

const SAMPLE = { select: { sampleCode: true, status: true, deletedAt: true } } as const;
const CODE = { select: { code: true } } as const;

/** What a record is read with to be sent: its sample (its parent's, on a sub) and its master codes. */
export const ODOO_RECORD_SELECT = {
  id: true,
  labCode: true,
  shiftDate: true,
  sequence: true,
  parentId: true,
  subCode: true,
  sampleIdent: true,
  bargingNo: true,
  sequenceNo: true,
  sampleNo: true,
  sackCount: true,
  measurementMethod: true,
  solutionId: true,
  measurementFinished: true,
  xrayInstrument: true,
  wp: true,
  w0: true,
  wd: true,
  remarks: true,
  updatedAt: true,
  // Spelled out rather than built from ODOO_ELEMENTS: Prisma types the result from these keys.
  ni: true, fe: true, co: true, sio2: true, mgo: true, cao: true, al2o3: true, cr: true, fe2o3: true,
  cr2o3: true, mno: true, na2o: true, p2o5: true, tio2: true, s: true, co2: true, zn: true, sum: true,
  sample: SAMPLE,
  parent: { select: { sample: SAMPLE } },
  place: CODE,
  rockType: CODE,
  nonProd: CODE,
  pit: CODE,
  sir: CODE,
} satisfies Prisma.LabRecordSelect;

export type OdooRecordSource = Prisma.LabRecordGetPayload<{ select: typeof ODOO_RECORD_SELECT }>;

export type OdooRow = Record<string, string | number | boolean | null>;

const STATUS = { PENDING: "pending", IN_PROGRESS: "in_progress", COMPLETED: "completed" } as const;

/** Odoo's sequence_no is a number: one written as text goes empty, and is read off the Sample ID. */
const odooNumber = (value: string | null) => {
  const number = plainNumber(value);
  return typeof number === "number" ? number : null;
};

const num = (value: Prisma.Decimal | null) => (value === null ? null : Number(value.toString()));

/** Odoo's Datetime as it is written over the API: UTC, "YYYY-MM-DD HH:MM:SS". */
const odooDatetime = (value: Date | null) => (value ? value.toISOString().slice(0, 19).replace("T", " ") : null);

export function toOdooRow(record: OdooRecordSource): OdooRow {
  // A sub-sample has no sample of its own: it is its parent's.
  const sample = record.sample ?? record.parent?.sample ?? null;
  const wp = num(record.wp);
  const w0 = num(record.w0);
  const wd = num(record.wd);
  const mc = moistureContent(wp, w0, wd);
  return {
    atara_id: record.id,
    parent_atara_id: record.parentId,
    lab_code: record.labCode,
    sample_code: sample?.sampleCode ?? null,
    sample_ident: record.sampleIdent,
    sample_status: sample ? STATUS[sample.status] : null,
    sub_code: record.subCode,
    shift_date: record.shiftDate.toISOString().slice(0, 10),
    sequence: record.sequence,
    place_code: record.place?.code ?? null,
    rock_type_code: record.rockType?.code ?? null,
    non_prod_code: record.nonProd?.code ?? null,
    pit_code: record.pit?.code ?? null,
    sir_code: record.sir?.code ?? null,
    barging_no: record.bargingNo,
    sequence_no: odooNumber(record.sequenceNo),
    sample_no: record.sampleNo,
    sack_count: record.sackCount,
    ...Object.fromEntries(ODOO_ELEMENTS.map((element) => [element, num(record[element])])),
    measurement_method: record.measurementMethod,
    solution_id: record.solutionId,
    measurement_finished: odooDatetime(record.measurementFinished),
    xray_instrument: record.xrayInstrument,
    mc_wp: wp,
    mc_w0: w0,
    mc_wd: wd,
    mc: mc === null ? null : Math.round(mc * 100) / 100,
    remarks: record.remarks,
    atara_updated_at: odooDatetime(record.updatedAt),
    // A removed sample is archived in Odoo, and back when it is restored.
    active: !sample?.deletedAt,
  };
}
