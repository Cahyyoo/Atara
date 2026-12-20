import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { can } from "@/core/lib/auth/permissions";
import { bulkUpdateLabRecordsSchema } from "@/modules/lab/validation/records";
import { diffLabRecord, labRecordValueSelect, type LabRecordValues } from "@/modules/lab/lib/records/lab-record";
import { IDENTITY_FIELDS, resolveSampleIdent } from "@/modules/lab/lib/samples/sample-ident-server";
import { ACTIVE_LAB_RECORD, ACTIVE_SAMPLE_RELATION } from "@/modules/lab/lib/samples/soft-delete";
import { readJsonBody, BODY_LIMIT } from "@/core/lib/http/api-request";
import { ensureSub, normalizeSubCode, syncBargingSubs, syncSubs } from "@/modules/lab/lib/records/sub-records";
import { findOverwrites, touchesResults, type Overwrite } from "@/modules/lab/lib/records/overwrite";
import { refuseFinalized, refuseReported } from "@/modules/lab/lib/records/report-lock";
import { lockLabRecords } from "@/modules/lab/lib/records/record-lock";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";
import { findAssayDuplicates, mergedAssay } from "@/modules/lab/lib/records/assay-duplicates-server";
import { DUPLICATE_BLOCKED_CODE, DUPLICATE_REFUSAL } from "@/modules/lab/lib/records/assay-duplicates";
import { TITLE_REFUSAL, bargingTitleIds } from "@/modules/lab/lib/records/barging-rules";
import { assignLabCodes } from "@/modules/lab/lib/samples/lab-code-assign";
import { advanceToAnalysis, touchesAssay } from "@/modules/lab/lib/stages/stage-auto";
import { BLANK_NI_CODE, BLANK_NI_REFUSAL, blankNiTooHigh, splitMarks } from "@/modules/lab/lib/records/below-limit";
import type { BulkDuplicate } from "@/modules/lab/types";
import { hidesSampleIdentFor } from "@/modules/lab/lib/settings/ident-visibility";

type UpdateValues = Record<string, unknown>;

function touchesIdentity(values: UpdateValues): boolean {
  return IDENTITY_FIELDS.some((field) => values[field] !== undefined);
}

const valueSelect = { ...labRecordValueSelect, labCode: true, parentId: true, controlIdent: true } satisfies Prisma.LabRecordSelect;
type Existing = LabRecordValues & { labCode: string | null; parentId: string | null; controlIdent: string | null };

/** A row of the request, its record (if it exists yet) and the values to write. */
interface Planned {
  record: Existing | null;
  /** For a sub-sample still to be created. */
  sub: { parentId: string; code: string } | null;
  values: UpdateValues;
}

/**
 * Results that read exactly like another row's in this save, or another
 * sample's already stored, are refused, as on the import: nothing allows
 * them. Only rows that write a result are compared.
 */
async function refuseDuplicates(planned: Planned[], hideIdent: boolean) {
  const writing = planned.filter((entry) => touchesAssay(entry.values));
  if (writing.length === 0) return;
  const found = await findAssayDuplicates(
    writing.map((entry) => ({
      id: entry,
      recordId: entry.record?.id ?? null,
      merged: mergedAssay(entry.record as unknown as Record<string, unknown> | null, entry.values),
    })),
    undefined,
    { hideIdent }
  );
  if (found.size === 0) return;
  const duplicates = [...found].map(([entry, { lines, samples }]) => ({
    id: entry.record?.id ?? null,
    lines: lines?.map((other) => other.record?.id ?? null),
    samples,
  }));
  throw new ApiError(DUPLICATE_REFUSAL, 409, DUPLICATE_BLOCKED_CODE, { duplicates } satisfies { duplicates: BulkDuplicate[] });
}

/** A BLANK reading more than 0.5 Ni was contaminated: nothing saves it. */
function refuseBlankNi(planned: Planned[], parentIdents: Map<string, string | null>) {
  const ids = planned.flatMap((entry) => {
    const record = entry.record ?? { sampleIdent: parentIdents.get(entry.sub!.parentId) ?? null };
    return blankNiTooHigh(record, entry.values.ni) ? [entry.record?.id ?? null] : [];
  });
  if (ids.length > 0) throw new ApiError(BLANK_NI_REFUSAL, 422, BLANK_NI_CODE, { ids });
}

export const PATCH = route({ capability: "enterResults" }, async ({ request, session }) => {
  const body = bulkUpdateLabRecordsSchema.parse(await readJsonBody(request, BODY_LIMIT.bulk));
  const hideIdent = hidesSampleIdentFor(session);

  /** The values a row writes: everything but what names its record. */
  const strip = (record: (typeof body.records)[number]): UpdateValues => {
    const values: UpdateValues = { ...record };
    delete values.id;
    delete values.parentId;
    delete values.subCode;
    return values;
  };

  // Rows naming a record by id.
  const ids = body.records.flatMap((record) => (record.id ? [record.id] : []));
  const existing = ids.length
    ? await prisma.labRecord.findMany({
        // A deleted row is simply not there to be written to; it falls into
        // the `missing` branch below and is reported by id like any unknown one.
        where: { id: { in: ids }, ...ACTIVE_LAB_RECORD },
        select: valueSelect,
    })
    : [];
  const byId = new Map<string, Existing>(existing.map((record) => [record.id, record]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new ApiError(`${missing.length} record(s) in this save no longer exist.`, 404);
  }

  // Rows naming a sub-sample by its parent and code: filled if it is already
  // there, created otherwise.
  const subRows = body.records.flatMap((record) =>
    !record.id && record.parentId && record.subCode
      ? [{ parentId: record.parentId, code: normalizeSubCode(record.subCode), values: strip(record) }]
      : []
  );
  const knownSubs = subRows.length
    ? await prisma.labRecord.findMany({
        where: { OR: subRows.map((row) => ({ parentId: row.parentId, subCode: row.code })) },
        select: { ...valueSelect, subCode: true },
    })
    : [];
  const parentIds = [...new Set(subRows.map((row) => row.parentId))];
  const parents = parentIds.length
    ? await prisma.labRecord.findMany({
        where: { id: { in: parentIds }, parentId: null, ...ACTIVE_SAMPLE_RELATION },
        select: { id: true, sampleIdent: true },
    })
    : [];
  if (parents.length !== parentIds.length) {
    throw new ApiError("A sample a sub-sample belongs to no longer exists.", 404);
  }

  const planned: Planned[] = [
    ...body.records.flatMap((entry) => {
      if (!entry.id) return [];
      const record = byId.get(entry.id)!;
      return [{ record, sub: null, values: strip(entry) }];
    }),
    ...subRows.map((row) => {
      const known = knownSubs.find((sub) => sub.parentId === row.parentId && sub.subCode === row.code);
      return known
        ? { record: known as Existing, sub: null, values: row.values }
        : { record: null, sub: { parentId: row.parentId, code: row.code }, values: row.values };
    }),
  ];

  // A sub-sample's identity is its parent's, kept in step; it is changed
  // there, not on the sub.
  if (planned.some((entry) => (entry.sub || entry.record?.parentId) && touchesIdentity(entry.values))) {
    throw new ApiError("A sub-sample's identity follows its parent; change it on the parent sample.", 422);
  }

  // Results, not identity. The row schema is the record's whole update shape,
  // identity columns included, and this route only asks for enterResults --
  // so without this an analyst could rewrite a sample's place, pit and Sample
  // ID, which only editSampleIdentity may. The paste screen never sends them.
  if (!can(session, "editSampleIdentity") && planned.some((entry) => touchesIdentity(entry.values))) {
    throw new ApiError("Your role may enter results, not change a sample's identity.", 403);
  }

  // A barging sample is a title: its results go on its sub-samples.
  const titles = await bargingTitleIds(planned.flatMap((entry) => (entry.record?.parentId === null ? [entry.record.id] : [])));
  const onTitle = planned.some(
    (entry) =>
      entry.record &&
      titles.has(entry.record.id) &&
      touchesAssay(diffLabRecord(entry.record, entry.values as Parameters<typeof diffLabRecord>[1]))
  );
  if (onTitle) throw new ApiError(TITLE_REFUSAL, 422);
  refuseBlankNi(planned, new Map(parents.map((parent) => [parent.id, parent.sampleIdent])));

  // Replacing a result that is already there is a decision, not a side
  // effect of a paste: it needs the request to say so. Asked twice: here, so
  // the screen hears at once, and again inside the write under a row lock,
  // because another save may land in between (see record-lock.ts).
  const refuseOverwrites = (entries: Planned[]) => {
    const overwrites = entries.flatMap((entry) => {
      if (!entry.record) return [];
      const fields = findOverwrites(entry.record as unknown as Record<string, unknown>, entry.values);
      return fields.length
        ? [
            {
              id: entry.record.id,
              labCode: entry.record.labCode,
              sampleIdent: hideIdent ? null : entry.record.sampleIdent,
              fields,
            },
          ]
        : [];
    });
    if (overwrites.length > 0 && !body.overwrite) {
      throw new ApiError(
        `${overwrites.length} record(s) already have results that this save would replace.`,
        409,
        "overwrite",
        { overwrites } satisfies { overwrites: { id: string; fields: Overwrite[] }[] }
      );
    }
    return new Set(overwrites.map((entry) => entry.id));
  };
  // The diff decides what is worth writing.
  const changesOf = (entries: Planned[]) =>
    entries.flatMap((entry) => {
      if (!entry.record) return [];
      const changes = diffLabRecord(entry.record, entry.values as Parameters<typeof diffLabRecord>[1]);
      return Object.keys(changes).length === 0
        ? []
        : [{ id: entry.record.id, record: entry.record, values: entry.values, changes }];
    });

  // A reported sample's results are final. Asked twice as well, for the same reason.
  const resulted = (entries: ReturnType<typeof changesOf>) =>
    entries.filter((entry) => touchesResults(entry.changes)).map((entry) => entry.id);
  const subParents = planned.flatMap((entry) => (entry.sub && touchesResults(entry.values) ? [entry.sub.parentId] : []));
  // In FINAL REPORT nothing changes, results or not; a new sub included.
  const touched = (entries: ReturnType<typeof changesOf>) => [
    ...entries.map((entry) => entry.id),
    ...planned.flatMap((entry) => (entry.sub ? [entry.sub.parentId] : [])),
  ];
  await refuseFinalized(touched(changesOf(planned)));
  await refuseReported([...resulted(changesOf(planned)), ...subParents]);

  let replacing = refuseOverwrites(planned);
  await refuseDuplicates(planned, hideIdent);
  const reasonFor = (id: string) =>
    body.reason ?? (replacing.has(id) ? "Overwrote earlier results" : null);

  // Pasting results never moves an identity column, so this is normally empty
  // and costs nothing. When a bulk edit does move one, the Sample ID has to be
  // rebuilt from the merged row — leaving it stale would keep the old pit
  // sitting inside the very value the next paste matches its rows on.
  for (const entry of planned) {
    if (!entry.record || !touchesIdentity(entry.values)) continue;
    const sampleIdent = await resolveSampleIdent(prisma, entry.record, entry.values);
    if (sampleIdent !== undefined) entry.values = { ...entry.values, sampleIdent };
  }

  let changed = changesOf(planned);
  const toCreate = planned.filter((entry) => entry.sub !== null);

  let created = 0;
  if (changed.length > 0 || toCreate.length > 0) {
    // Everything lands together: one bad row cancels the whole save.
    await prisma.$transaction(
      async (tx) => {
        // The rows as they are now, held until this save commits.
        const fresh = await lockLabRecords(
          tx,
          planned.flatMap((entry) => (entry.record ? [entry.record.id] : [])),
          valueSelect
        );
        const current = planned.map((entry) =>
          entry.record ? { ...entry, record: (fresh.get(entry.record.id) as Existing | undefined) ?? entry.record } : entry
        );
        replacing = refuseOverwrites(current);
        changed = changesOf(current);
        await refuseFinalized(touched(changed), tx);
        await refuseReported([...resulted(changed), ...subParents], tx);

        const changedSubs: string[] = [];
        for (const entry of toCreate) {
          const sub = await ensureSub(tx, entry.sub!.parentId, entry.sub!.code, session.userId);
          if (sub.created) created += 1;
          // Another save may have created and filled this sub a moment ago.
          const subNow = (await lockLabRecords(tx, [sub.id], valueSelect)).get(sub.id)!;
          if (!sub.created) refuseOverwrites([{ ...entry, record: subNow as Existing, sub: null }]);
          const changes = diffLabRecord(subNow, entry.values as Parameters<typeof diffLabRecord>[1]);
          if (Object.keys(changes).length === 0) continue;
          await tx.labRecord.update({
            where: { id: sub.id },
            data: { ...(splitMarks(entry.values, subNow) as Prisma.LabRecordUncheckedUpdateInput), updatedById: session.userId },
          });
          await tx.labRecordAudit.create({
            data: {
              labRecordId: sub.id,
              changedById: session.userId,
              changes: changes as unknown as Prisma.InputJsonObject,
              reason: body.reason ?? null,
            },
          });
          changedSubs.push(sub.id);
        }

        for (const entry of changed) {
          await tx.labRecord.update({
            where: { id: entry.id },
            data: {
              // "<0.01" is written as 0.01, with its "<" kept in belowLimit.
              ...(splitMarks(entry.values, entry.record) as Prisma.LabRecordUncheckedUpdateInput),
              updatedById: session.userId,
            },
          });
        }
        if (changed.length > 0) {
          await tx.labRecordAudit.createMany({
            data: changed.map((entry) => ({
              labRecordId: entry.id,
              changedById: session.userId,
              changes: entry.changes as unknown as Prisma.InputJsonObject,
              reason: reasonFor(entry.id),
            })),
          });
        }

        await enqueueOdooSync(tx, [...changed.map((entry) => entry.id), ...changedSubs]);
        // Results saved: their samples are in analysis now.
        await advanceToAnalysis(
          tx,
          [...changed.filter((entry) => touchesAssay(entry.changes)).map((entry) => entry.id), ...changedSubs],
          session.userId
        );

        // A parent whose identity moved takes its subs with it.
        await syncSubs(
          tx,
          changed.filter((entry) => entry.values.sampleIdent !== undefined).map((entry) => entry.id)
        );
        // A first Sample ID brings its sample a lab code.
        await assignLabCodes(
          tx,
          changed.filter((entry) => entry.values.sampleIdent).map((entry) => entry.id),
          session.userId
        );
        // And the barging ones among them their nine sub-samples.
        await syncBargingSubs(
          tx,
          changed.filter((entry) => touchesIdentity(entry.values)).map((entry) => entry.id),
          session.userId
        );
      },
      { timeout: 30_000 }
    );
  }

  // The author of this change is about to look for it on the dashboard.
  labDataChanged();
  return jsonSuccess({ updated: changed.length + toCreate.length, created, submitted: body.records.length });
});
