import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { readJsonBody } from "@/core/lib/http/api-request";
import { updateSampleIdentitySchema } from "@/modules/lab/validation/samples";
import { diffLabRecord, toLabRecordDTO } from "@/modules/lab/lib/records/lab-record";
import {
  findIdentHolder,
  identTakenMessage,
  resolveSampleIdent,
} from "@/modules/lab/lib/samples/sample-ident-server";
import { ACTIVE_SAMPLE } from "@/modules/lab/lib/samples/soft-delete";
import { createSubs, normalizeSubCode, syncBargingSubs, syncSubs } from "@/modules/lab/lib/records/sub-records";
import { assignLabCodes } from "@/modules/lab/lib/samples/lab-code-assign";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";
import { refuseFinalized } from "@/modules/lab/lib/records/report-lock";
import { advanceToReceived } from "@/modules/lab/lib/stages/stage-auto";
import { settleOccurredAt } from "@/modules/lab/lib/stages/occurred-at";
import { plainNumber } from "@/modules/lab/lib/samples/sample-ident";
import type { LabRecordDTO } from "@/modules/lab/types";

/**
 * A phone from before the sample number could be text reads only a number
 * there: "919" as text would show as empty, and be wiped by its next save.
 */
const forPhone = (record: LabRecordDTO) => ({ ...record, sequenceNo: plainNumber(record.sequenceNo) });

/**
 * The identity as it stands, for the form that fills it in. Always whole: the
 * lab admin may keep Sample IDs off the mobile app, but whoever is filling one
 * in is shown what they are filling in.
 */
export const GET = route<{ code: string }>({ capability: "editSampleIdentity" }, async ({ params }) => {
  const sample = await prisma.sample.findFirst({
    where: { sampleCode: decodeURIComponent(params.code), ...ACTIVE_SAMPLE },
    select: {
      sampleCode: true,
      labRecord: { include: { subs: { select: { subCode: true }, orderBy: { subCode: "asc" } } } },
    },
  });
  if (!sample?.labRecord) {
    throw new ApiError("Sample not found.", 404);
  }
  return jsonSuccess({
    sampleCode: sample.sampleCode,
    sampleIdent: sample.labRecord.sampleIdent,
    // The sub-samples it already has, ticked on the form.
    subs: sample.labRecord.subs.map((sub) => sub.subCode),
    labRecord: forPhone(toLabRecordDTO(sample.labRecord)),
  });
});

/**
 * A sample's identity -- and so its Sample ID -- filled in or corrected by
 * barcode, the way the preparator does it from the mobile app with the bag in
 * hand. The same rules as the record dialog on the website: the id is
 * recomposed from the parts, a clash names the sample that already holds it,
 * and every change is audited.
 *
 * `subs` names sub-samples to make under it -- the codes ticked on the form.
 * Those already there are left as they are, and none is ever removed here.
 *
 * `dryRun` answers what the id would become and whether it is free, so the
 * form can warn while it is being filled in; nothing is written.
 *
 * Saved with a Sample ID, a sample on no stage yet is received with it
 * (advanceToReceived): the preparator no longer scans it to DITERIMA apart.
 *
 * A save the phone queued with no signal or no server brings `receivedAt`,
 * when it was saved there, and `labCode`, the code the phone gave it: the
 * sample is received at that time and keeps that code if it is still free
 * (lab-code-assign.ts). The record in the reply carries the code it got.
 */
export const PATCH = route<{ code: string }>(
  { capability: "editSampleIdentity" },
  async ({ request, session, params }) => {
    const { dryRun, subs, labCode: proposed, receivedAt, ...identity } = updateSampleIdentitySchema.parse(
      await readJsonBody(request)
    );

    const sample = await prisma.sample.findFirst({
      where: { sampleCode: decodeURIComponent(params.code), ...ACTIVE_SAMPLE },
      select: {
        labRecord: { include: { subs: { select: { subCode: true } } } },
        logs: { orderBy: { scannedAt: "desc" }, take: 1, select: { scannedAt: true } },
      },
    });
    const existing = sample?.labRecord;
    if (!existing) {
      throw new ApiError("Sample not found.", 404);
    }
    const at = receivedAt ? settleOccurredAt(new Date(receivedAt), sample.logs[0]?.scannedAt) : undefined;

    const result = await prisma.$transaction(async (tx) => {
      // A sample in FINAL REPORT is done with: its identity and subs stay as they are.
      await refuseFinalized([existing.id], tx);
      const sampleIdent = await resolveSampleIdent(tx, existing, identity);
      const next = sampleIdent === undefined ? existing.sampleIdent : sampleIdent;
      const clash =
        next && next !== existing.sampleIdent ? await findIdentHolder(tx, next, existing.id) : null;

      const payload = sampleIdent === undefined ? identity : { ...identity, sampleIdent };
      const changes = diffLabRecord(existing, payload);
      const identityChanged = Object.keys(changes).length > 0;
      const there = new Set(existing.subs.map((sub) => sub.subCode));
      const newSubs = (subs ?? []).map(normalizeSubCode).filter((code) => !there.has(code));
      const changed = identityChanged || newSubs.length > 0;

      if (dryRun) return { record: existing, sampleIdent: next, changed, clash };
      if (clash) throw new ApiError(identTakenMessage(next!, clash), 409);

      if (identityChanged) {
        await tx.labRecord.update({
          where: { id: existing.id },
          data: { ...payload, updatedById: session.userId },
        });
        await tx.labRecordAudit.create({
          data: {
            labRecordId: existing.id,
            changedById: session.userId,
            changes: changes as unknown as Prisma.InputJsonObject,
          },
        });
        await enqueueOdooSync(tx, [existing.id]);
        // Its sub-samples carry its identity: they move with it.
        if (sampleIdent !== undefined) await syncSubs(tx, [existing.id]);
        // The first Sample ID brings the sample its lab code.
        await assignLabCodes(tx, [existing.id], session.userId, { at, proposed });
        // A barging sample gets its nine sub-samples.
        await syncBargingSubs(tx, [existing.id], session.userId);
      }
      // Last, so they are named after the identity and the code just given.
      if (newSubs.length > 0) await createSubs(tx, new Map([[existing.id, newSubs]]), session.userId);
      const saved = await tx.labRecord.findUniqueOrThrow({ where: { id: existing.id } });
      // Saved again unchanged, a sample still waiting is received all the same.
      const received =
        saved.sampleIdent && saved.sampleId ? await advanceToReceived(tx, [saved.sampleId], session.userId, at) : [];

      return { record: saved, sampleIdent: saved.sampleIdent, changed: changed || received.length > 0, clash: null };
    });

    // The preparator's change shows on the dashboard straight away.
    if (result.changed && !dryRun) labDataChanged();
    return jsonSuccess({
      sampleIdent: result.sampleIdent,
      changed: result.changed,
      clash: result.clash,
      labRecord: forPhone(toLabRecordDTO(result.record)),
    });
  }
);
