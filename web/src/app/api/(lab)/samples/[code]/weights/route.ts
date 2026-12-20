import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { readJsonBody } from "@/core/lib/http/api-request";
import { updateSampleWeightsSchema } from "@/modules/lab/validation/records";
import { diffLabRecord } from "@/modules/lab/lib/records/lab-record";
import { weighingProblem } from "@/modules/lab/lib/records/mc";
import { ACTIVE_SAMPLE } from "@/modules/lab/lib/samples/soft-delete";
import { loadStages } from "@/modules/lab/lib/stages/stages-cache";
import { isFinalized } from "@/modules/lab/lib/stages/stages";
import { refuseFinalized } from "@/modules/lab/lib/records/report-lock";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";
import { bargingMcSubs, weighingOf } from "@/modules/lab/lib/samples/barging-subs";

/**
 * The moisture-content weighing -- Wp, W0 and Wd -- by barcode, from the
 * preparator's phone. The weighing is theirs alone: the Database role reads
 * it on the website and no longer changes it there.
 *
 * Only the final Wd is kept. The phone works it out from the dry weighings
 * (W17, W19, ...) and sends it once two in a row agree; those stay on the phone.
 *
 * A barging sample is weighed once, and the weighing kept on its three MC
 * subs alike -- the only ones of its nine that report a moisture content --
 * never on its title or the other subs (barging-subs.ts).
 */

const WEIGHTS = ["wp", "w0", "wd"] as const;

/** The stage a sample is weighed from: wet preparation. */
const WEIGHED_FROM = "WET_PREP";

async function findSample(code: string) {
  const sample = await prisma.sample.findFirst({
    where: { sampleCode: decodeURIComponent(code), ...ACTIVE_SAMPLE },
    select: {
      sampleCode: true,
      currentStage: true,
      labRecord: { include: { subs: { orderBy: { subCode: "asc" as const } } } },
    },
  });
  if (!sample?.labRecord) throw new ApiError("Sample not found.", 404);
  return { ...sample, labRecord: sample.labRecord };
}

/** Whether the sample has reached wet preparation, where it is weighed. */
async function isReady(stage: { sequenceOrder: number } | null): Promise<boolean> {
  const from = (await loadStages()).find((each) => each.key === WEIGHED_FROM);
  return stage !== null && from !== undefined && stage.sequenceOrder >= from.sequenceOrder;
}

const grams = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));

function view(sample: Awaited<ReturnType<typeof findSample>>, ready: boolean) {
  const weighing = weighingOf(sample.labRecord);
  return {
    sampleCode: sample.sampleCode,
    wp: grams(weighing.wp),
    w0: grams(weighing.w0),
    wd: grams(weighing.wd),
    // In FINAL REPORT the weighing is locked with everything else.
    locked: isFinalized(sample.currentStage?.key),
    ready,
  };
}

export const GET = route<{ code: string }>({ capability: "editMoisture" }, async ({ params }) => {
  const sample = await findSample(params.code);
  return jsonSuccess(view(sample, await isReady(sample.currentStage)));
});

/** Wp, W0 and Wd; one left out keeps the stored one. Checked as it will stand. */
export const PATCH = route<{ code: string }>({ capability: "editMoisture" }, async ({ request, session, params }) => {
  const data = updateSampleWeightsSchema.parse(await readJsonBody(request));
  const sample = await findSample(params.code);
  const record = sample.labRecord;
  if (!(await isReady(sample.currentStage))) {
    throw new ApiError("This sample has not reached wet preparation yet; it is weighed from there.", 409);
  }

  // A value left out keeps the one the phone was shown.
  const shown = weighingOf(record);
  const weight = (key: (typeof WEIGHTS)[number]) => (data[key] !== undefined ? data[key] : grams(shown[key]));
  const problem = weighingProblem(weight("wp"), weight("w0"), weight("wd"));
  if (problem) throw new ApiError(problem, 422);

  // A barging sample's goes on its MC subs, written in full so the three
  // agree; any other sample's on its own record.
  const mcSubs = bargingMcSubs(record);
  const weighed = mcSubs.length > 0 ? mcSubs : [record];
  const written = mcSubs.length > 0 ? { wp: weight("wp"), w0: weight("w0"), wd: weight("wd") } : data;
  const edits = weighed
    .map((target) => ({ target, changes: diffLabRecord(target, written) }))
    .filter(({ changes }) => Object.keys(changes).length > 0);
  if (edits.length > 0) {
    await prisma.$transaction(async (tx) => {
      // A sample in FINAL REPORT is done with: its weighing stays as it is.
      await refuseFinalized([record.id], tx);
      for (const { target, changes } of edits) {
        await tx.labRecord.update({ where: { id: target.id }, data: { ...written, updatedById: session.userId } });
        await tx.labRecordAudit.create({
          data: { labRecordId: target.id, changedById: session.userId, changes: changes as unknown as Prisma.InputJsonObject },
        });
      }
      await enqueueOdooSync(tx, edits.map(({ target }) => target.id));
    });
    labDataChanged();
  }
  return jsonSuccess(view(await findSample(params.code), true));
});
