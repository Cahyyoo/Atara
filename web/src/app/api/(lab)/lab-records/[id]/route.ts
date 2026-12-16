import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { updateLabRecordSchema } from "@/modules/lab/validation/records";
import { diffLabRecord, toLabRecordDTO } from "@/modules/lab/lib/records/lab-record";
import {
  IDENTITY_FIELDS,
  findIdentHolder,
  identTakenMessage,
  resolveSampleIdent,
} from "@/modules/lab/lib/samples/sample-ident-server";
import { ACTIVE_LAB_RECORD } from "@/modules/lab/lib/samples/soft-delete";
import { readJsonBody } from "@/core/lib/http/api-request";
import { syncBargingSubs, syncSubs } from "@/modules/lab/lib/records/sub-records";
import { touchesResults } from "@/modules/lab/lib/records/overwrite";
import { refuseFinalized, refuseReported } from "@/modules/lab/lib/records/report-lock";
import { findAssayDuplicates, mergedAssay } from "@/modules/lab/lib/records/assay-duplicates-server";
import { DUPLICATE_BLOCKED_CODE, DUPLICATE_REFUSAL } from "@/modules/lab/lib/records/assay-duplicates";
import { TITLE_REFUSAL, bargingTitleIds } from "@/modules/lab/lib/records/barging-rules";
import { assignLabCodes } from "@/modules/lab/lib/samples/lab-code-assign";
import { advanceToAnalysis, touchesAssay } from "@/modules/lab/lib/stages/stage-auto";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";
import { BLANK_NI_CODE, BLANK_NI_REFUSAL, blankNiTooHigh, splitMarks } from "@/modules/lab/lib/records/below-limit";

export const PATCH = route<{ id: string }>({ capability: "editDatabase" }, async ({ request, session, params }) => {
  const { id } = params;
  // Never the weighing: Wp, W0 and Wd are the preparator's, from the phone.
  const data = updateLabRecordSchema.parse(await readJsonBody(request));

  // A deleted sample's record is not editable; it reads as missing,
  // which is what it is until someone restores it.
  const existing = await prisma.labRecord.findFirst({
    where: { id, ...ACTIVE_LAB_RECORD },
  });
  if (!existing) {
    throw new ApiError("Sample record not found.", 404);
  }
  // A control reading is of a reference sample: there is nothing to identify.
  if (existing.controlIdent && IDENTITY_FIELDS.some((field) => data[field] !== undefined)) {
    throw new ApiError("A control reading has no sample identity.", 422);
  }
  // A sub-sample's identity is its parent's, kept in step from there.
  if (existing.parentId && IDENTITY_FIELDS.some((field) => data[field] !== undefined)) {
    throw new ApiError("A sub-sample's identity follows its parent; change it on the parent sample.", 422);
  }

  const record = await prisma.$transaction(async (tx) => {
    // A sample in FINAL REPORT is done with: nothing about it changes.
    await refuseFinalized([id], tx);
    // Rebuilt on every write that could move one of its parts: the id is
    // stored, so a corrected pit would otherwise leave the old one in it.
    // Not on a sub-sample, whose id is its parent's with its code: composed
    // from the parts alone it would be the parent's own, and clash with it.
    const sampleIdent = existing.parentId || existing.controlIdent ? undefined : await resolveSampleIdent(tx, existing, data);
    // Named rather than left to the unique index, whose refusal would say
    // only that something already exists. Identities are now filled in
    // here, after the barcodes are made, so this is where clashes surface.
    if (sampleIdent && sampleIdent !== existing.sampleIdent) {
      const holder = await findIdentHolder(tx, sampleIdent, id);
      if (holder) throw new ApiError(identTakenMessage(sampleIdent, holder), 409);
    }
    const payload = sampleIdent === undefined ? data : { ...data, sampleIdent };
    // A BLANK reading more than 0.5 Ni was contaminated: nothing saves it.
    const identity = { controlIdent: existing.controlIdent, sampleIdent: sampleIdent ?? existing.sampleIdent };
    if (blankNiTooHigh(identity, payload.ni)) throw new ApiError(BLANK_NI_REFUSAL, 422, BLANK_NI_CODE);

    const changes = diffLabRecord(existing, payload);
    const hasChanges = Object.keys(changes).length > 0;

    // A reported sample's results are final.
    if (touchesResults(changes)) await refuseReported([id], tx);

    if (touchesAssay(changes)) {
      // A barging sample is a title: its results go on its sub-samples.
      if ((await bargingTitleIds([id], tx)).size > 0) throw new ApiError(TITLE_REFUSAL, 422);
      // No sample's results may read like another's. A reference sample is
      // meant to read the same every time, so it is not held to it.
      if (!existing.controlIdent) {
        const merged = mergedAssay(existing as unknown as Record<string, unknown>, payload);
        const alike = (await findAssayDuplicates([{ id, recordId: id, merged }], tx)).get(id);
        if (alike) {
          const names = alike.samples?.length ? ` (${alike.samples.join(", ")})` : "";
          throw new ApiError(`${DUPLICATE_REFUSAL}${names}`, 409, DUPLICATE_BLOCKED_CODE);
        }
      }
    }

    // "<0.01" is written as 0.01, with its "<" kept in belowLimit.
    const written = splitMarks(payload, existing) as Prisma.LabRecordUncheckedUpdateInput;
    const updated = await tx.labRecord.update({
      where: { id },
      data: hasChanges ? { ...written, updatedById: session.userId } : written,
    });

    if (hasChanges) {
      await tx.labRecordAudit.create({
        data: {
          labRecordId: id,
          changedById: session.userId,
          changes: changes as unknown as Prisma.InputJsonObject,
        },
      });
      await enqueueOdooSync(tx, [id]);
    }
    // Its sub-samples carry its identity: they move with it.
    if (sampleIdent !== undefined) await syncSubs(tx, [id]);
    // Results saved: the sample is in analysis now.
    if (touchesAssay(changes)) await advanceToAnalysis(tx, [id], session.userId);
    // The first Sample ID brings the sample its lab code.
    const coded = await assignLabCodes(tx, [id], session.userId);
    // A barging sample gets its nine sub-samples.
    if ("sampleIdent" in changes || "nonProdId" in changes) await syncBargingSubs(tx, [id], session.userId);

    return coded.length ? tx.labRecord.findUniqueOrThrow({ where: { id } }) : updated;
  });

  // The author of this change is about to look for it on the dashboard.
  labDataChanged();
  return jsonSuccess(toLabRecordDTO(record));
});
