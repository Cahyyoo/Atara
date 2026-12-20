import { Prisma, type LabRecord } from "@prisma/client";
import { toShiftDateInputValue } from "@/modules/lab/lib/stages/shift-date";
import { parseDayInput } from "@/core/lib/wita-time";
import { searchIdentForms } from "@/modules/lab/lib/samples/sample-ident";
import { BARGING_MARKER_CODES, compareSubCodes } from "@/modules/lab/lib/samples/barging-subs";
import { belowLimitKeys, withMarks } from "@/modules/lab/lib/records/below-limit";
import type { LabRecordDTO } from "@/modules/lab/types";
import type { IdentFilter, LabResultFilter } from "@/modules/lab/validation/records";

/** Prisma returns Decimal columns as Decimal objects; DTOs expose plain numbers. */
function toNumber(value: Prisma.Decimal | null): number | null {
  return value === null ? null : Number(value);
}

export function toLabRecordDTO(record: LabRecord): LabRecordDTO {
  return {
    id: record.id,
    sampleId: record.sampleId,
    labCode: record.labCode,
    shiftDate: toShiftDateInputValue(record.shiftDate),
    sequence: record.sequence,
    parentId: record.parentId,
    subCode: record.subCode,
    controlIdent: record.controlIdent,
    ni: toNumber(record.ni),
    fe: toNumber(record.fe),
    co: toNumber(record.co),
    sio2: toNumber(record.sio2),
    mgo: toNumber(record.mgo),
    cao: toNumber(record.cao),
    al2o3: toNumber(record.al2o3),
    cr: toNumber(record.cr),
    fe2o3: toNumber(record.fe2o3),
    cr2o3: toNumber(record.cr2o3),
    mno: toNumber(record.mno),
    na2o: toNumber(record.na2o),
    p2o5: toNumber(record.p2o5),
    tio2: toNumber(record.tio2),
    s: toNumber(record.s),
    co2: toNumber(record.co2),
    zn: toNumber(record.zn),
    sum: toNumber(record.sum),
    belowLimit: belowLimitKeys(record),
    measurementMethod: record.measurementMethod,
    solutionId: record.solutionId,
    measurementFinished: record.measurementFinished?.toISOString() ?? null,
    xrayInstrument: record.xrayInstrument,
    wp: toNumber(record.wp),
    w0: toNumber(record.w0),
    wd: toNumber(record.wd),
    needsMc: record.needsMc,
    placeId: record.placeId,
    rockTypeId: record.rockTypeId,
    nonProdId: record.nonProdId,
    pitId: record.pitId,
    sirId: record.sirId,
    bargingNo: record.bargingNo,
    sequenceNo: record.sequenceNo,
    sampleNo: record.sampleNo,
    sackCount: record.sackCount,
    sampleIdent: record.sampleIdent,
    remarks: record.remarks,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** One of the sub-samples a barging sample is told by (its ORI and MC ones). */
const BARGING_SUB = { subCode: { in: [...BARGING_MARKER_CODES] } } satisfies Prisma.LabRecordWhereInput;

/** A sample whose results are all on its sub-samples, and complete there. */
export const COMPLETE_BARGING_TITLE = {
  AND: [{ ni: null }, { subs: { some: BARGING_SUB } }, { subs: { none: { ni: null } } }],
} satisfies Prisma.LabRecordWhereInput;

/** Shared between the list endpoint and the CSV export so both filter identically. */
export function buildLabRecordWhere(query: {
  search?: string;
  placeId?: string;
  shiftDate?: string;
  /** Shift-day range, both ends inclusive. */
  from?: string;
  to?: string;
  /**
   * Whether a result has been entered, judged by Ni alone.
   *
   * One column rather than "all five main elements": Ni is the grade the
   * mine is paid on and the first figure the lab reports, a single-column
   * test stays cheap on a large table, and "partly entered" is a state
   * the entry grid already makes visible cell by cell.
   */
  results?: LabResultFilter;
  /** Whether the record has its Sample ID yet (identity is filled in after the barcode). */
  ident?: IdentFilter;
  /** Admin-only: shows what was deleted instead of what remains. */
  deleted?: boolean;
  /** Only samples whose current stage is this far along, or further. */
  minStageOrder?: number;
  /** False leaves the control readings out: they are no sample of the mine's. */
  controls?: boolean;
  /** False searches the Lab Code and barcode only: for a role the Sample ID is hidden from. */
  identSearch?: boolean;
}): Prisma.LabRecordWhereInput {
  // One or the other, never both at once: a list mixing live and deleted
  // rows would need a column to tell them apart and a rule for every
  // action offered on them.
  // Pages hold the parent records; each brings its sub-samples along, so a
  // filter that a sub matches still finds the parent it is listed under.
  const sample: Prisma.LabRecordWhereInput = {
    sample: {
      is: {
        deletedAt: query.deleted ? { not: null } : null,
        ...(query.minStageOrder !== undefined
          ? { currentStage: { is: { sequenceOrder: { gte: query.minStageOrder } } } }
          : {}),
      },
    },
    ...(query.ident ? { sampleIdent: query.ident === "missing" ? null : { not: null } } : {}),
  };
  // Control readings are listed among the samples, though they have no barcode
  // to be deleted, stage to be at, or identity to be filled in.
  const where: Prisma.LabRecordWhereInput = {
    parentId: null,
    ...(query.controls === false || query.deleted || query.ident === "missing"
      ? sample
      : { OR: [sample, { controlIdent: { not: null } }] }),
  };
  const and: Prisma.LabRecordWhereInput[] = [];

  if (query.search) {
    // `sample` is already spoken for by the deleted filter above, so the
    // code search goes through `is` rather than replacing that key.
    // The Sample ID is asked for in every hand it could have been written in:
    // the stored id separates its leading group with spaces, and a preparator
    // reading one off an older sheet types slashes throughout. A Lab Code has
    // only ever had one form, so it is matched as typed.
    const own = [
      { labCode: { contains: query.search } },
      ...(query.identSearch === false
        ? []
        : searchIdentForms(query.search).map((form) => ({ sampleIdent: { contains: form } }))),
    ];
    and.push({
      OR: [
        ...own,
        { sample: { is: { sampleCode: { contains: query.search } } } },
        { controlIdent: { contains: query.search } },
        { subs: { some: { OR: own } } },
      ],
    });
  }
  if (query.placeId) {
    where.placeId = query.placeId;
  }
  if (query.shiftDate) {
    const shiftDate = parseDayInput(query.shiftDate);
    if (shiftDate) {
      where.shiftDate = shiftDate;
    }
  } else if (query.from || query.to) {
    const from = query.from ? parseDayInput(query.from) : null;
    const to = query.to ? parseDayInput(query.to) : null;
    // Shift dates are stored as midnight UTC of the day, so an inclusive
    // range is simply gte/lte on those midnights.
    if (from || to) {
      where.shiftDate = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    }
  }
  if (query.results) {
    const ni = query.results === "missing" ? null : { not: null };
    // A barging title never has an Ni of its own: it waits while a sub does.
    const own = query.results === "missing" ? { ni, subs: { none: BARGING_SUB } } : { ni };
    and.push({ OR: [own, { subs: { some: { ni } } }] });
  }
  if (and.length > 0) where.AND = and;

  return where;
}

export const labRecordInclude = {
  sample: {
    select: {
      id: true,
      sampleCode: true,
      status: true,
      // Named columns rather than the whole Stage row: the tables only show the
      // name, and the row carries a TEXT description nobody reads here.
      // `key` so the tables can translate the name; without it stageLabel
      // always fell back to the stored wording.
      currentStage: { select: { id: true, key: true, name: true, sequenceOrder: true } },
    },
  },
  // Listed under their parent, in the order of their codes.
  subs: { orderBy: { subCode: "asc" } },
} satisfies Prisma.LabRecordInclude;

type IncludedRecord = Prisma.LabRecordGetPayload<{ include: typeof labRecordInclude }>;
type IncludedSample = NonNullable<IncludedRecord["sample"]>;

export function toLabRecordSampleSummary(sample: IncludedSample, leadTimeHours?: number | null) {
  return {
    id: sample.id,
    sampleCode: sample.sampleCode,
    status: sample.status,
    currentStage: sample.currentStage,
    ...(leadTimeHours !== undefined ? { leadTimeHours } : {}),
  };
}

/**
 * A parent record as the tables list it, its sub-samples along with it. A sub
 * carries its parent's sample: it is the same container, and every row in the
 * table links to one.
 */
export function toLabRecordListItem(record: IncludedRecord, leadTimes?: ReadonlyMap<string, number | null>) {
  if (record.controlIdent) {
    // It has no sample; the tables name a row by one, so its own name stands in.
    const sample: ReturnType<typeof toLabRecordSampleSummary> = {
      id: record.id,
      sampleCode: record.controlIdent,
      status: "PENDING",
      currentStage: null,
    };
    return { ...toLabRecordDTO(record), sample, subs: [] };
  }
  const sample = toLabRecordSampleSummary(
    record.sample!,
    leadTimes ? (leadTimes.get(record.sample!.id) ?? null) : undefined
  );
  return {
    ...toLabRecordDTO(record),
    sample,
    subs: [...record.subs]
      .sort((a, b) => compareSubCodes(a.subCode, b.subCode))
      .map((sub) => ({ ...toLabRecordDTO(sub), sample })),
  };
}

export interface LabRecordChange {
  from: number | string | boolean | null;
  to: number | string | boolean | null;
}

/**
 * The only columns an edit can touch. Bulk save and CSV import read thousands of
 * rows purely to diff them, so they select this instead of the whole record —
 * which would drag the remarks TEXT and the code/date metadata along for nothing.
 */
export const labRecordValueSelect = {
  id: true,
  ni: true,
  fe: true,
  co: true,
  sio2: true,
  mgo: true,
  cao: true,
  al2o3: true,
  cr: true,
  fe2o3: true,
  cr2o3: true,
  mno: true,
  na2o: true,
  p2o5: true,
  tio2: true,
  s: true,
  co2: true,
  zn: true,
  sum: true,
  // The "<" beside a result: a diff compares "<0.01", not 0.01 (below-limit.ts).
  belowLimit: true,
  measurementMethod: true,
  solutionId: true,
  measurementFinished: true,
  xrayInstrument: true,
  wp: true,
  w0: true,
  wd: true,
  // The identity columns come along so an update that moves one of them can be
  // diffed against what is there, and so the Sample ID can be recomposed from
  // the merged result rather than from the update alone.
  placeId: true,
  rockTypeId: true,
  nonProdId: true,
  pitId: true,
  sirId: true,
  bargingNo: true,
  sequenceNo: true,
  sampleNo: true,
  sackCount: true,
  sampleIdent: true,
  remarks: true,
} satisfies Prisma.LabRecordSelect;

export type LabRecordValues = Prisma.LabRecordGetPayload<{ select: typeof labRecordValueSelect }>;

/** Compares a stored record against an update, keeping only the columns that actually differ. */
/**
 * Flattens a stored or submitted value into something comparable and loggable.
 *
 * Decimal columns arrive as Decimal objects and dates as Date objects; both
 * compare by identity, so two equal timestamps would otherwise look like a
 * change on every save and fill the audit trail with edits nobody made.
 */
function comparable(value: unknown): number | string | boolean | null {
  if (value == null) return null;
  if (value instanceof Prisma.Decimal) return Number(value);
  if (value instanceof Date) return value.toISOString();
  return value as number | string | boolean;
}

export function diffLabRecord(
  existing: LabRecordValues,
  update: Record<string, number | string | boolean | Date | null | undefined>
): Record<string, LabRecordChange> {
  // A result read below the limit compares as "<0.01": adding or dropping the
  // "<" is a change, logged as such.
  const current = withMarks(existing) as unknown as Record<string, unknown>;
  const changes: Record<string, LabRecordChange> = {};

  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) {
      continue;
    }
    const before = comparable(current[key]);
    const after = comparable(value);
    if (before !== after) {
      changes[key] = { from: before, to: after };
    }
  }

  return changes;
}
