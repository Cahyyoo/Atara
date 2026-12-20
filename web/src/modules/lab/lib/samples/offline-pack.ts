import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { ACTIVE_SAMPLE } from "@/modules/lab/lib/samples/soft-delete";
import { plainNumber } from "@/modules/lab/lib/samples/sample-ident";
import { FINAL_REPORT_STAGE_KEY } from "@/modules/lab/lib/stages/stages";
import { formatShiftDate, getShiftDate } from "@/modules/lab/lib/stages/shift-date";
import { weighingOf } from "@/modules/lab/lib/samples/barging-subs";

/**
 * What the preparator's phone keeps so it can work with no signal, or with the
 * server down: every live sample (not deleted, not in FINAL REPORT) in a few
 * fields -- enough to check a barcode, find a sample by its Lab Code, open the
 * identity form and the MC weighing, and move it on. The phone queues what is
 * done with it and sends it when it can.
 *
 * The whole identity is sent, as the identity form's own endpoint does; a phone
 * kept from Sample IDs is told so by `identHidden` and shows none of it.
 *
 * With `since`, only what changed after it: the changed samples still live,
 * and the codes of those that are no longer (deleted or finalized) to drop.
 */

/** Lab-code days the phone may number in: today's shift day and the two before. */
const LAB_CODE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

const PACK_SELECT = {
  sampleCode: true,
  deletedAt: true,
  updatedAt: true,
  currentStage: { select: { id: true, key: true } },
  labRecord: {
    select: {
      id: true,
      labCode: true,
      sampleIdent: true,
      placeId: true,
      rockTypeId: true,
      nonProdId: true,
      pitId: true,
      sirId: true,
      bargingNo: true,
      sequenceNo: true,
      sampleNo: true,
      sackCount: true,
      needsMc: true,
      wp: true,
      w0: true,
      wd: true,
      updatedAt: true,
      // The weights too: a barging sample's weighing is kept on its MC subs.
      subs: { select: { subCode: true, wp: true, w0: true, wd: true }, orderBy: { subCode: "asc" } },
    },
  },
} satisfies Prisma.SampleSelect;

type PackRow = Prisma.SampleGetPayload<{ select: typeof PACK_SELECT }>;

export interface OfflineSample {
  sampleCode: string;
  labRecordId: string | null;
  labCode: string | null;
  sampleIdent: string | null;
  identHidden: boolean;
  placeId: string | null;
  rockTypeId: string | null;
  nonProdId: string | null;
  pitId: string | null;
  sirId: string | null;
  bargingNo: string | null;
  sequenceNo: string | number | null;
  sampleNo: number | null;
  sackCount: number | null;
  needsMc: boolean;
  subs: string[];
  stageId: string | null;
  stageKey: string | null;
  wp: number | null;
  w0: number | null;
  wd: number | null;
}

export interface OfflinePack {
  /** Ask with this as `since` next time. Taken before the reads, so nothing written meanwhile is missed. */
  generatedAt: string;
  full: boolean;
  samples: OfflineSample[];
  /** Codes no longer live since `since`: the phone drops them. Empty on a full pack. */
  removed: string[];
  /** The highest lab-code number given so far on each recent shift day, `yyyyMMdd` to number. */
  labCodeLast: Record<string, number>;
}

const isLive = (row: PackRow) => row.deletedAt === null && row.currentStage?.key !== FINAL_REPORT_STAGE_KEY;

const grams = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));

function toOfflineSample(row: PackRow, hide: boolean): OfflineSample {
  const record = row.labRecord;
  const weighing = record ? weighingOf(record) : null;
  return {
    sampleCode: row.sampleCode,
    labRecordId: record?.id ?? null,
    labCode: record?.labCode ?? null,
    sampleIdent: record?.sampleIdent ?? null,
    identHidden: hide && Boolean(record?.sampleIdent),
    placeId: record?.placeId ?? null,
    rockTypeId: record?.rockTypeId ?? null,
    nonProdId: record?.nonProdId ?? null,
    pitId: record?.pitId ?? null,
    sirId: record?.sirId ?? null,
    bargingNo: record?.bargingNo ?? null,
    sequenceNo: plainNumber(record?.sequenceNo ?? null),
    sampleNo: record?.sampleNo ?? null,
    sackCount: record?.sackCount ?? null,
    needsMc: record?.needsMc ?? true,
    subs: record?.subs.map((sub) => sub.subCode).filter((code): code is string => code !== null) ?? [],
    stageId: row.currentStage?.id ?? null,
    stageKey: row.currentStage?.key ?? null,
    wp: grams(weighing?.wp ?? null),
    w0: grams(weighing?.w0 ?? null),
    wd: grams(weighing?.wd ?? null),
  };
}

/** The highest number given on each of the last few shift days. */
async function recentLabCodeNumbers(now: Date): Promise<Record<string, number>> {
  const today = getShiftDate(now);
  const from = new Date(today.getTime() - (LAB_CODE_DAYS - 1) * DAY_MS);
  const rows = await prisma.labRecord.groupBy({
    by: ["shiftDate"],
    where: { shiftDate: { gte: from }, sequence: { not: null } },
    _max: { sequence: true },
  });
  return Object.fromEntries(
    rows
      .filter((row) => row._max.sequence !== null)
      .map((row) => [formatShiftDate(row.shiftDate), row._max.sequence as number])
  );
}

export async function loadOfflinePack(options: { since?: Date; hide: boolean; now?: Date }): Promise<OfflinePack> {
  const now = options.now ?? new Date();
  const { since, hide } = options;

  const where: Prisma.SampleWhereInput = since
    ? {
        OR: [
          { updatedAt: { gt: since } },
          { labRecord: { is: { updatedAt: { gt: since } } } },
          // A barging sample weighed: the weighing lands on its MC subs.
          { labRecord: { is: { subs: { some: { updatedAt: { gt: since } } } } } },
        ],
      }
    : {
        ...ACTIVE_SAMPLE,
        OR: [{ currentStageId: null }, { currentStage: { key: { not: FINAL_REPORT_STAGE_KEY } } }],
      };

  const [rows, labCodeLast] = await Promise.all([
    prisma.sample.findMany({ where, select: PACK_SELECT, orderBy: { sampleCode: "asc" } }),
    recentLabCodeNumbers(now),
  ]);

  return {
    generatedAt: now.toISOString(),
    full: !since,
    samples: rows.filter(isLive).map((row) => toOfflineSample(row, hide)),
    removed: since ? rows.filter((row) => !isLive(row)).map((row) => row.sampleCode) : [],
    labCodeLast,
  };
}
