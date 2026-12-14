import { prisma } from "@/core/lib/prisma";
import { loadStages } from "@/modules/lab/lib/stages/stages-cache";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { correctStageSchema } from "@/modules/lab/validation/samples";
import { evaluateStageTransition } from "@/modules/lab/lib/stages/stage-transition";
import { readJsonBody } from "@/core/lib/http/api-request";
import { applyStageMove } from "@/modules/lab/lib/stages/stage-move";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { FINAL_REPORT_STAGE_KEY } from "@/modules/lab/lib/stages/stages";

/**
 * An administrator putting a sample on the stage it should be on, from its
 * page on the website: back, forward, or past a stage, always with a reason.
 *
 * Always a correction, so it is logged and shown as one on the timeline and
 * in the activity trail, under the administrator's name. Written by the same
 * code as a scan, so a correction racing a scan loses or wins the same way.
 *
 * It is also the only way out of FINAL REPORT, but never the way in: that
 * move is the Database team's own (samples/final-report).
 */
export const POST = route<{ code: string }>({ capability: "correctStage" }, async ({ request, session, params }) => {
  const { code } = params;
  const body = correctStageSchema.parse(await readJsonBody(request));

  const [sample, stages] = await Promise.all([
    prisma.sample.findUnique({
      where: { sampleCode: decodeURIComponent(code) },
      include: { currentStage: true },
    }),
    loadStages(),
  ]);
  if (!sample) {
    throw new ApiError("Sample not found.", 404);
  }
  if (sample.deletedAt !== null) {
    throw new ApiError("This sample was removed from the database.", 410);
  }
  if (sample.currentStageId === body.stageId) {
    throw new ApiError("The sample is already on that stage.", 409);
  }
  if (stages.find((stage) => stage.id === body.stageId)?.key === FINAL_REPORT_STAGE_KEY) {
    throw new ApiError("Only the Database team moves a sample to FINAL REPORT.", 403);
  }

  const decision = evaluateStageTransition({
    stages,
    currentOrder: sample.currentStage?.sequenceOrder ?? 0,
    targetStageId: body.stageId,
    role: session.role,
    force: true,
    canOverride: true,
    reason: body.reason,
  });
  if (!decision.ok) {
    throw new ApiError(decision.message, decision.httpStatus, decision.code);
  }

  const updated = await applyStageMove({
    sample,
    decision,
    userId: session.userId,
    notes: body.reason,
  });

  // The administrator is about to look for the change on the dashboard.
  labDataChanged();
  return jsonSuccess(updated);
});
