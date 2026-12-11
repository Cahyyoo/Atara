import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { controlIdentOf } from "@/modules/lab/lib/records/control-reading";
import { diffLabRecord, labRecordValueSelect, type LabRecordValues } from "@/modules/lab/lib/records/lab-record";
import type { ImportSheet } from "@/modules/lab/lib/records/lab-record-import";
import { readMeasurementFinished } from "@/modules/lab/lib/records/measurement-time";
import { findOverwrites } from "@/modules/lab/lib/records/overwrite";
import { getShiftDate } from "@/modules/lab/lib/stages/shift-date";
import { touchesAssay } from "@/modules/lab/lib/stages/stage-auto";

/** One reading of a reference sample, as a sheet names it (control-reading.ts). */
export interface ControlReading {
  ident: string;
  measuredAt: Date;
}

type Values = Record<string, number | string | Date | null>;

/** A reading's name in a Map: which reference, measured when. */
const nameOf = ({ ident, measuredAt }: ControlReading) => `${ident}|${measuredAt.getTime()}`;

/** The reading a row is of: a reference sample's name, and a time it was measured. */
function readingOf(key: string, time: string): ControlReading | null {
  const ident = controlIdentOf(key);
  const read = ident ? readMeasurementFinished(time.trim()) : null;
  return ident && read?.ok ? { ident, measuredAt: read.value } : null;
}

/** Those of these readings already stored, by name. */
async function findStored(wanted: readonly ControlReading[]): Promise<Map<string, LabRecordValues>> {
  if (wanted.length === 0) return new Map();
  const rows = await prisma.labRecord.findMany({
    where: {
      controlIdent: { in: [...new Set(wanted.map((reading) => reading.ident))] },
      measurementFinished: { in: wanted.map((reading) => reading.measuredAt) },
    },
    select: { ...labRecordValueSelect, controlIdent: true },
  });
  return new Map(rows.map((row) => [nameOf({ ident: row.controlIdent!, measuredAt: row.measurementFinished! }), row]));
}

/**
 * The control readings among a sheet's rows -- only ever a row whose key
 * names no sample (`isUnknown`) -- and what storing one would do.
 */
export async function loadControlReadings(
  sheet: Pick<ImportSheet, "fields" | "rows">,
  keys: readonly string[],
  isUnknown: (key: string) => boolean
) {
  const time = sheet.fields.find((field) => field.key === "measurementFinished")?.index ?? -1;
  const readings = sheet.rows.map(({ cells }, index) =>
    isUnknown(keys[index]) ? readingOf(keys[index], cells[time] ?? "") : null
  );
  const stored = await findStored(readings.filter((reading) => reading !== null));

  return {
    /** The reading row `index` is of, or null when it is none. */
    at: (index: number) => readings[index],
    /** Null when nothing was read: a name and a time alone are no reading. */
    plan(reading: ControlReading, values: Values) {
      const known = stored.get(nameOf(reading));
      // Nothing is there yet for a new one, so everything filled in is a change.
      const filledIn = Object.fromEntries(
        Object.entries(diffLabRecord({} as LabRecordValues, values)).filter(([, change]) => change.to !== null)
      );
      if (!touchesAssay(filledIn)) return null;
      const changes = known ? diffLabRecord(known, values) : filledIn;
      const overwrites = known ? findOverwrites(known, values) : [];
      const changed = Object.keys(changes).length > 0;
      return {
        row: {
          status: !known ? ("create" as const) : changed ? ("update" as const) : ("unchanged" as const),
          changes,
          ...(overwrites.length ? { overwrites } : {}),
        },
        entry: changed
          ? {
              recordId: known?.id ?? null,
              ...(known ? {} : { control: reading }),
              changes,
              overwrites: overwrites.length > 0,
            }
          : null,
      };
    },
  };
}

/**
 * Makes the record of a reading, or finds the one already there -- another
 * save may have made it since this one looked. Returns its id.
 */
export async function ensureControlReading(
  tx: Prisma.TransactionClient,
  { ident, measuredAt }: ControlReading,
  userId: string
): Promise<string> {
  const key = { controlIdent: ident, measurementFinished: measuredAt };
  const existing = await tx.labRecord.findUnique({
    where: { controlIdent_measurementFinished: key },
    select: { id: true },
  });
  if (existing) return existing.id;
  const created = await tx.labRecord.create({
    data: { ...key, shiftDate: getShiftDate(measuredAt), updatedById: userId },
    select: { id: true },
  });
  return created.id;
}
