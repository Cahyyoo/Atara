import { invalidateAnalytics } from "@/modules/lab/lib/analytics/analytics-cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { importLabRecordsSchema, updateLabRecordSchema } from "@/modules/lab/validation/records";
import { diffLabRecord, labRecordValueSelect, type LabRecordChange } from "@/modules/lab/lib/records/lab-record";
import { MAX_IMPORT_ROWS, readImportCell, readImportSheet } from "@/modules/lab/lib/records/lab-record-import";
import type { ImportPreviewRow } from "@/modules/lab/types";
import { readJsonBody, BODY_LIMIT } from "@/core/lib/http/api-request";
import { ensureSub, resolvePastedKeys } from "@/modules/lab/lib/records/sub-records";
import { findOverwrites } from "@/modules/lab/lib/records/overwrite";
import { lockLabRecords } from "@/modules/lab/lib/records/record-lock";
import { findAssayDuplicates, mergedAssay } from "@/modules/lab/lib/records/assay-duplicates-server";
import { isBargingCodeOutOfRange, numberBargingKeys } from "@/modules/lab/lib/samples/barging-subs";
import {
  BARGING_CODE_REFUSAL,
  BARGING_DUPLICATE_CODE,
  BARGING_DUPLICATE_REFUSAL,
  TITLE_REFUSAL,
  bargingOptionId,
  bargingTitleIds,
} from "@/modules/lab/lib/records/barging-rules";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";
import { advanceToAnalysis, touchesAssay } from "@/modules/lab/lib/stages/stage-auto";
import { ensureControlReading, loadControlReadings, type ControlReading } from "@/modules/lab/lib/records/control-readings-server";

type Values = Record<string, number | string | Date | null>;
type DiffInput = Parameters<typeof diffLabRecord>[0];

const freshSelect = { ...labRecordValueSelect, id: true, labCode: true } satisfies Prisma.LabRecordSelect;

/**
 * Marks the rows about to be written whose results read exactly like another
 * row's in this import, or another sample's already stored. A warning, not a
 * refusal: the summary counts them, and applying asks for `duplicates` -- but
 * for a barging sub-sample's (`noDuplicate`), which nothing allows.
 */
async function markDuplicates(
  preview: ImportPreviewRow[],
  writes: { row: ImportPreviewRow; recordId: string | null; merged: Record<string, unknown> }[]
) {
  const found = await findAssayDuplicates(writes.map(({ row, recordId, merged }) => ({ id: row, recordId, merged })));
  for (const [row, { lines, samples }] of found) {
    if (lines) row.duplicateLines = lines.map((other) => other.line);
    if (samples) row.duplicateOf = samples;
  }
  return preview.filter((row) => row.duplicateLines || row.duplicateOf).length;
}

/** As with replacing results: saving look-alikes is a decision the request states. */
function refuseDuplicates(preview: ImportPreviewRow[], count: number, blocked: number, allowed: boolean) {
  if (count === 0 || (allowed && blocked === 0)) return;
  throw new ApiError(
    blocked > 0
      ? BARGING_DUPLICATE_REFUSAL
      : `${count} row(s) have results that read exactly like another row's or another sample's.`,
    409,
    blocked > 0 ? BARGING_DUPLICATE_CODE : "duplicate",
    {
      duplicates: preview
        .filter((row) => row.duplicateLines || row.duplicateOf)
        .map((row) => ({ line: row.line, labCode: row.labCode, lines: row.duplicateLines, samples: row.duplicateOf })),
    }
  );
}

/**
 * What follows the rows an import wrote, in its transaction: they go to Odoo,
 * and the samples given results are in analysis now.
 */
async function afterWrite(tx: Prisma.TransactionClient, audits: Prisma.LabRecordAuditCreateManyInput[], userId: string) {
  await enqueueOdooSync(tx, audits.map((audit) => audit.labRecordId));
  const resulted = audits.filter((audit) => touchesAssay(audit.changes as Record<string, unknown>));
  await advanceToAnalysis(tx, resulted.map((audit) => audit.labRecordId), userId);
}

export const POST = route({ capability: "enterResults" }, async ({ request, session }) => {
  // Its own cap: the schema allows a 2,000,000-character sheet, and the 64 KB
  // default refused any import past a few hundred rows with a 413.
  const body = importLabRecordsSchema.parse(await readJsonBody(request, BODY_LIMIT.csvImport));

  const read = readImportSheet(body.csv);
  if (!read.ok) {
    // Coded, so the paste screen can explain each in the reader's language.
    const messages: Record<typeof read.error, string> = {
      empty: "Paste or choose a sheet with a header row and at least one row of results.",
      noKey: 'The sheet needs a "Sample ID" column so each row can be matched to a sample.',
      noFields: "None of the columns are results this app stores (Ni, Fe, Co, SiO2, MgO, ...).",
      tooMany: `This sheet has ${read.count} rows. Split it into parts of at most ${MAX_IMPORT_ROWS}.`,
    };
    throw new ApiError(messages[read.error], 422, `import-${read.error}`);
  }
  const { keyIndex, fields, rows: dataRows } = read.sheet;

  // Every Sample ID looked up the way the paste screen reads it: spaces and
  // slashes alike, the sack count optional, and a bracketed code after a
  // matched sample naming a sub-sample of it -- new if it is not there yet.
  // A deleted sample matches nothing, so its row is reported as unknown
  // rather than quietly written to.
  // A barging sample's three of a kind, written alike, are numbered in order.
  const sampleKeys = numberBargingKeys(dataRows.map((row) => (row.cells[keyIndex] ?? "").trim()));
  const keys = [...new Set(sampleKeys.filter(Boolean))];
  const resolved = new Map((keys.length ? await resolvePastedKeys(keys) : []).map((entry) => [entry.key, entry]));

  // What names no sample but may be a reference sample, read to check the XRF.
  const readings = await loadControlReadings(read.sheet, sampleKeys, (key) => resolved.get(key)?.status === "unknown");

  // Barging titles take no results; their sub-samples take none like another's.
  const bargingId = await bargingOptionId();
  const titles = await bargingTitleIds(
    [...resolved.values()].flatMap((entry) =>
      entry.status === "found" && entry.record.parentId === null ? [entry.record.id] : []
    )
  );
  const isBarging = (nonProdId: string | null) => bargingId !== null && nonProdId === bargingId;
  const noDuplicate = (nonProdId: string | null) => (isBarging(nonProdId) ? { noDuplicate: true } : {});

  const preview: ImportPreviewRow[] = [];
  // Each row about to be written, with its results as they would stand after.
  const writes: { row: ImportPreviewRow; recordId: string | null; merged: Record<string, unknown> }[] = [];
  const toApply: {
    recordId: string | null;
    sub: { parentId: string; code: string } | null;
    /** A control reading not stored yet. */
    control?: ControlReading;
    values: Values;
    changes: Record<string, LabRecordChange>;
    overwrites: boolean;
  }[] = [];

  dataRows.forEach(({ line, cells: row }, index) => {
    const key = sampleKeys[index];
    const noun = "Sample ID";

    if (!key) {
      preview.push({ line, labCode: "", status: "invalid", changes: {}, message: `Missing ${noun}.`, field: "sampleIdent" });
      return;
    }

    const match = resolved.get(key);
    if (match?.status === "ambiguous") {
      preview.push({
        line,
        labCode: key,
        status: "invalid",
        changes: {},
        message: "This Sample ID fits more than one sample once the sack count is left out. Add the sack count.",
        field: "sampleIdent",
      });
      return;
    }
    // A reference sample's name alone does not say which reading this is:
    // without the time it was measured it is a name like any other.
    const reading = readings.at(index);
    const unknown: ImportPreviewRow = {
      line,
      labCode: key,
      status: "unknown",
      changes: {},
      message: `No sample with this ${noun}.`,
      field: "sampleIdent",
    };
    if (!match || (match.status === "unknown" && !reading)) {
      preview.push(unknown);
      return;
    }
    const target = match.status === "found" ? match.record : match.status === "newSub" ? match.parent : null;
    const sampleCode = target?.sample.sampleCode;

    if (match.status === "found" && titles.has(match.record.id)) {
      preview.push({ line, labCode: key, sampleCode, status: "invalid", changes: {}, message: TITLE_REFUSAL, field: "sampleIdent" });
      return;
    }

    if (match.status === "newSub" && isBargingCodeOutOfRange(match.code) && isBarging(match.parent.nonProdId)) {
      preview.push({ line, labCode: key, sampleCode, status: "invalid", changes: {}, message: BARGING_CODE_REFUSAL, field: "sampleIdent" });
      return;
    }

    const raw: Record<string, string | number | null> = {};
    let badCell: { message: string; field: string } | null = null;

    for (const field of fields) {
      const cell = readImportCell(field.key, (row[field.index] ?? "").trim());
      if ("error" in cell) {
        badCell ??= { message: cell.error, field: field.key };
        continue;
      }
      raw[field.key] = cell.value;
    }

    if (badCell) {
      preview.push({ line, labCode: key, sampleCode, status: "invalid", changes: {}, ...badCell });
      return;
    }

    const parsed = updateLabRecordSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      preview.push({
        line,
        labCode: key,
        sampleCode,
        status: "invalid",
        changes: {},
        message: `${issue.path.join(".") || "value"}: ${issue.message}`,
        field: typeof issue.path[0] === "string" ? issue.path[0] : undefined,
      });
      return;
    }
    const values = parsed.data as Values;

    if (match.status === "unknown") {
      const plan = readings.plan(reading!, values);
      // Not among `writes`: a reference sample is meant to read the same
      // every time, so its results are never held against another's.
      preview.push(plan ? { line, labCode: key, control: true, ...plan.row } : unknown);
      if (plan?.entry) toApply.push({ sub: null, values, ...plan.entry });
      return;
    }

    if (match.status === "newSub") {
      // Nothing is there yet, so everything filled in is a change.
      const changes = Object.fromEntries(
        Object.entries(diffLabRecord({} as DiffInput, values)).filter(([, change]) => change.to !== null)
      );
      const created: ImportPreviewRow = {
        line,
        labCode: key,
        sampleCode,
        status: "create",
        subCode: match.code,
        changes,
        ...noDuplicate(match.parent.nonProdId),
      };
      preview.push(created);
      writes.push({ row: created, recordId: null, merged: values });
      toApply.push({
        recordId: null,
        sub: { parentId: match.parent.id, code: match.code },
        values,
        changes,
        overwrites: false,
      });
      return;
    }

    const record = match.record as unknown as DiffInput & Record<string, unknown>;
    const changes = diffLabRecord(record, values);
    if (Object.keys(changes).length === 0) {
      preview.push({ line, labCode: key, sampleCode, status: "unchanged", changes: {} });
      return;
    }

    const overwrites = findOverwrites(record, values);
    const updated: ImportPreviewRow = {
      line,
      labCode: key,
      sampleCode,
      status: "update",
      changes,
      ...(overwrites.length ? { overwrites } : {}),
      ...(match.record.parentId ? noDuplicate(match.record.nonProdId) : {}),
    };
    preview.push(updated);
    writes.push({ row: updated, recordId: match.record.id, merged: mergedAssay(record, values) });
    // The diff is kept rather than recomputed below: it is the audit payload.
    toApply.push({ recordId: match.record.id, sub: null, values, changes, overwrites: overwrites.length > 0 });
  });

  const summary = {
    total: preview.length,
    update: preview.filter((row) => row.status === "update").length,
    create: preview.filter((row) => row.status === "create").length,
    unchanged: preview.filter((row) => row.status === "unchanged").length,
    control: preview.filter((row) => row.status === "create" && row.control).length,
    unknown: preview.filter((row) => row.status === "unknown").length,
    invalid: preview.filter((row) => row.status === "invalid").length,
    overwrite: preview.filter((row) => (row.overwrites?.length ?? 0) > 0).length,
    duplicate: writes.length ? await markDuplicates(preview, writes) : 0,
    // Counted once markDuplicates has been over the rows.
    blocked: preview.filter((row) => row.noDuplicate && (row.duplicateLines || row.duplicateOf)).length,
  };

  // Nothing is written until the user has seen the preview and confirmed it.
  if (!body.apply) {
    return jsonSuccess({ rows: preview, summary, applied: false });
  }

  if (summary.invalid > 0) {
    throw new ApiError("Fix the invalid rows before applying this import.", 422);
  }
  // Replacing results already there is a decision the request has to state.
  if (summary.overwrite > 0 && !body.overwrite) {
    throw new ApiError(
      `${summary.overwrite} row(s) would replace results that are already there.`,
      409,
      "overwrite",
      {
        overwrites: preview
          .filter((row) => row.overwrites?.length)
          .map((row) => ({ labCode: row.labCode, sampleCode: row.sampleCode, fields: row.overwrites })),
      }
    );
  }

  refuseDuplicates(preview, summary.duplicate, summary.blocked, body.duplicates);

  if (toApply.length > 0) {
    await prisma.$transaction(
      async (tx) => {
        // The preview was read before this transaction; another save may
        // have filled some of these rows since. Read them again under a lock
        // and hold the overwrite rule against what is there now.
        const fresh = await lockLabRecords(
          tx,
          toApply.flatMap((entry) => (entry.recordId ? [entry.recordId] : [])),
          freshSelect
        );
        const raced: string[] = [];
        const audits: Prisma.LabRecordAuditCreateManyInput[] = [];
        for (const entry of toApply) {
          const id = entry.sub
            ? (await ensureSub(tx, entry.sub.parentId, entry.sub.code, session.userId)).id
            : entry.control
              ? await ensureControlReading(tx, entry.control, session.userId)
              : entry.recordId!;
          const now = entry.sub || entry.control ? (await lockLabRecords(tx, [id], freshSelect)).get(id) : fresh.get(id);
          let { changes, overwrites } = entry;
          if (now) {
            const record = now as unknown as DiffInput & Record<string, unknown>;
            overwrites = findOverwrites(record, entry.values).length > 0;
            if (overwrites && !body.overwrite) {
              raced.push(now.labCode ?? id);
              continue;
            }
            changes = diffLabRecord(record, entry.values);
            if (Object.keys(changes).length === 0) continue;
          }
          await tx.labRecord.update({ where: { id }, data: { ...entry.values, updatedById: session.userId } });
          audits.push({
            labRecordId: id,
            changedById: session.userId,
            changes: changes as unknown as Prisma.InputJsonObject,
            reason: body.reason ?? (overwrites ? "CSV import, overwrote earlier results" : "CSV import"),
          });
        }
        if (raced.length > 0) {
          throw new ApiError(
            `${raced.length} row(s) were given results by someone else while this import was open. Preview it again.`,
            409,
            "overwrite",
            { overwrites: raced.map((labCode) => ({ labCode })) }
          );
        }
        await tx.labRecordAudit.createMany({ data: audits });
        await afterWrite(tx, audits, session.userId);
      },
      { timeout: 30_000 }
    );
  }

  // The author of this change is about to look for it on the dashboard.
  invalidateAnalytics();
  return jsonSuccess({ rows: preview, summary, applied: true });
});
