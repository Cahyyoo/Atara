import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, handleApiError } from "@/core/lib/http/api-response";
import { requireCapability } from "@/core/lib/http/api-auth";
import { can } from "@/core/lib/auth/permissions";
import { listLabRecordsQuerySchema } from "@/modules/lab/validation/records";
import { COMPLETE_BARGING_TITLE, buildLabRecordWhere, labRecordInclude, toLabRecordListItem } from "@/modules/lab/lib/records/lab-record";
import { LabCache } from "@/modules/lab/lib/live/lab-data";
import { DEEP_OFFSET_ROWS, listScanGate } from "@/modules/lab/lib/gates";
import { loadStages } from "@/modules/lab/lib/stages/stages-cache";
import { PREPARATOR_LAST_STAGE } from "@/modules/lab/lib/stages/stages";
import { leadTimeHours, stageMoments } from "@/modules/lab/lib/records/mc";
import { hidesSampleIdentFor, visibleListItem } from "@/modules/lab/lib/settings/ident-visibility";

interface ResultCounts {
  missing: number;
  present: number;
}

/** How long a page count or filter label is kept, the data not changing (lab-data.ts). */
const COUNT_TTL_MS = 15_000;
const listTotals = new LabCache<number>(COUNT_TTL_MS, 128);
/** One page of the list, as answered: every caller's the same, the rights to it checked first. */
const listAnswers = new LabCache<Awaited<ReturnType<typeof listAnswer>>>(30_000, 64);
const resultCounts = new LabCache<ResultCounts>(COUNT_TTL_MS, 64);

/**
 * How many have a result and how many are still waiting for one. A barging
 * sample has none of its own: it counts as done once all its subs have one.
 */
async function countResults(where: ReturnType<typeof buildLabRecordWhere>): Promise<ResultCounts> {
  const [all, titles] = await Promise.all([
    prisma.labRecord.aggregate({ where, _count: { _all: true, ni: true } }),
    prisma.labRecord.count({ where: { AND: [where, COMPLETE_BARGING_TITLE] } }),
  ]);
  const present = all._count.ni + titles;
  return { missing: all._count._all - present, present };
}

function listPage(
  where: ReturnType<typeof buildLabRecordWhere>,
  query: Pick<ReturnType<typeof listLabRecordsQuerySchema.parse>, "sort" | "order" | "page" | "pageSize">
) {
  return prisma.labRecord.findMany({
    where,
    include: labRecordInclude,
    orderBy:
      query.sort === "shiftDate"
        ? [{ shiftDate: query.order }, { sequence: query.order }]
        : query.sort === "measurementFinished"
          ? // Not measured yet comes last either way: it has no place on the timeline.
            // Newest first that is MySQL's own order, and left to it: asked for
            // by name, the whole table is sorted to show one page of it.
            [
              { measurementFinished: query.order === "desc" ? "desc" : { sort: "asc", nulls: "last" } },
              { shiftDate: "desc" },
              { sequence: "desc" },
            ]
          : [{ [query.sort]: query.order }, { shiftDate: "desc" }, { sequence: "desc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
  });
}

/**
 * Each listed sample's lead time, from receipt to report: one query for the
 * page, over only those two stages' scans.
 */
async function leadTimesOf(sampleIds: string[]): Promise<Map<string, number | null>> {
  const stages = await loadStages();
  const receivedId = stages.find((stage) => stage.key === "RECEIVED")?.id;
  const reportId = stages.find((stage) => stage.key === "REPORT")?.id;
  const times = new Map<string, number | null>();
  if (!receivedId || !reportId || sampleIds.length === 0) return times;

  const logs = await prisma.sampleLog.findMany({
    where: { sampleId: { in: sampleIds }, stageId: { in: [receivedId, reportId] } },
    select: { sampleId: true, stageId: true, scannedAt: true },
    orderBy: { scannedAt: "asc" },
  });
  const bySample = new Map<string, typeof logs>();
  for (const log of logs) bySample.set(log.sampleId, [...(bySample.get(log.sampleId) ?? []), log]);
  for (const [sampleId, own] of bySample) {
    const { receivedAt, reportAt } = stageMoments(own, { receivedId, reportId });
    times.set(sampleId, leadTimeHours(receivedAt, reportAt));
  }
  return times;
}

type ListQuery = ReturnType<typeof listLabRecordsQuerySchema.parse> & { identSearch: boolean };

/** What GET answers, read from the database. */
async function listAnswer(query: ListQuery) {
  // The Enter Results page lists what the preparators have handed over:
  // dry prep and on (results saved move a sample to analysis, still listed).
  const minStageOrder = query.ready
    ? (await loadStages()).find((stage) => stage.key === PREPARATOR_LAST_STAGE)?.sequenceOrder
    : undefined;
  const where = buildLabRecordWhere({ ...query, minStageOrder });

  /**
   * How many match with and without a result, for the labels on the result
   * filter. Asked for only by the entry page, and two counts on the same
   * filter -- the table is already filtered this way for the list itself.
   */
  // One statement, not two: COUNT(ni) counts the rows with a result, and
  // the difference from COUNT(*) is the rows without one. Same filters as
  // the list, minus the result filter itself.
  //
  // Both counts walk every matching record through its sample (for the
  // soft-delete filter): seconds each once the table is in the hundreds of
  // thousands, and they ran again on every page turn. They are shared across
  // the pages of one filter instead.
  const countsWhere = buildLabRecordWhere({ ...query, minStageOrder, results: undefined });

  // A text search or a very deep page reads every record; only a few run at
  // once, so they cannot take every connection from the preparators' scans.
  const fullRead = Boolean(query.search) || (query.page - 1) * query.pageSize > DEEP_OFFSET_ROWS;
  const release = fullRead ? listScanGate.acquire() : () => {};
  let total: number;
  let rows: Awaited<ReturnType<typeof listPage>>;
  let counts: ResultCounts | null;
  try {
    const countsPromise = query.counts
      ? resultCounts.get(JSON.stringify(countsWhere), () => countResults(countsWhere))
      : null;
    [total, rows] = await Promise.all([
      listTotals.get(JSON.stringify(where), () => prisma.labRecord.count({ where })),
      listPage(where, query),
    ]);
    counts = countsPromise ? await countsPromise : null;
  } finally {
    release();
  }
  const leadTimes = await leadTimesOf([...new Set(rows.flatMap((row) => (row.sample ? [row.sample.id] : [])))]);

  return {
    ...(counts ? { counts } : {}),
    records: rows.map((row) => toLabRecordListItem(row, leadTimes)),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function GET(request: NextRequest) {
  try {
    // The Sample Database and Enter Results pages list these; a preparator,
    // whose work is on the mobile app, has no page that does.
    const session = await requireCapability(request, "readLabRecords");
    // The analysts work by Lab Code: the Sample ID is neither shown to them
    // nor searched on their behalf, so it cannot be guessed from what matches.
    const hide = hidesSampleIdentFor(session);

    const { searchParams } = new URL(request.url);
    const query: ListQuery = {
      identSearch: !hide,
      ...listLabRecordsQuerySchema.parse({
        // Only a role with viewDeletedRecords may look at what was deleted. Read
        // off the session rather than trusted from the query string, or the flag
        // would be a way around the rule rather than subject to it.
        deleted: can(session, "viewDeletedRecords")
          ? (searchParams.get("deleted") ?? undefined)
          : undefined,
        search: searchParams.get("search") ?? undefined,
        placeId: hide ? undefined : (searchParams.get("placeId") ?? undefined),
        shiftDate: searchParams.get("shiftDate") ?? undefined,
        from: searchParams.get("from") ?? undefined,
        to: searchParams.get("to") ?? undefined,
        results: searchParams.get("results") ?? undefined,
        ident: searchParams.get("ident") ?? undefined,
        counts: searchParams.get("counts") ?? undefined,
        ready: searchParams.get("ready") ?? undefined,
        sort: searchParams.get("sort") ?? undefined,
        order: searchParams.get("order") ?? undefined,
        page: searchParams.get("page") ?? undefined,
        pageSize: searchParams.get("pageSize") ?? undefined,
      }),
    };

    // Hidden after the shared cache, per caller: the cached page is everyone's.
    const answer = await listAnswers.get(JSON.stringify(query), () => listAnswer(query));
    return jsonSuccess(
      hide ? { ...answer, records: answer.records.map((record) => visibleListItem(record, true)) } : answer
    );
  } catch (error) {
    return handleApiError(error);
  }
}
