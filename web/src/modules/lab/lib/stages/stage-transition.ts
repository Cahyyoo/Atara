import type { SampleStatus } from "@/modules/lab/types";
import { can, type Role } from "@/core/lib/auth/permissions";

export interface StageLike {
  id: string;
  name: string;
  sequenceOrder: number;
}

export type StageTransition =
  | { ok: true; stage: StageLike; isCorrection: boolean; status: SampleStatus }
  | { ok: false; httpStatus: number; message: string; code?: string };

export interface StageTransitionInput {
  /** All stages, ordered by sequenceOrder ascending. */
  stages: StageLike[];
  /** sequenceOrder of the sample's current stage; 0 when it has not entered one. */
  currentOrder: number;
  targetStageId: string;
  role: Role;
  /** Roles with `overrideStage` only (preparators): skip the ordering rules. */
  force?: boolean;
  reason?: string | null;
  /**
   * Whether `force` is honoured. Defaults to the role's `overrideStage`; the
   * website's stage correction passes true, having already checked
   * `correctStage` itself.
   */
  canOverride?: boolean;
  /**
   * The furthest stage (sequenceOrder) this move may reach, override or not.
   * The scan passes PREP KERING's: what comes after is the analyst's, whose
   * saved results move the sample on (stage-auto.ts). Unset: no limit, as for
   * the administrator's correction.
   */
  maxOrder?: number;
}

/** The sample is already on the stage asked for: nothing is left to do. */
export const STAGE_ALREADY_RECORDED = "STAGE_ALREADY_RECORDED";

/** The stage asked for lies past the furthest this move may reach. */
export const STAGE_BEYOND_LIMIT = "STAGE_BEYOND_LIMIT";

/** The sample is already past the furthest stage this move may touch. */
export const STAGE_PAST_LIMIT = "STAGE_PAST_LIMIT";

/**
 * The sample has no Sample ID yet. A scan does not move it until it has one:
 * the id is what every sheet downstream finds the sample by, and the
 * preparator holding the bag is the one who can read it off the label.
 */
export const SAMPLE_IDENT_REQUIRED = "SAMPLE_IDENT_REQUIRED";

/**
 * Decides whether a scan may move a sample to a stage.
 *
 * Pure on purpose: the scan endpoint owns the database writes, this owns the
 * rules, and the rules can be tested without a server.
 */
export function evaluateStageTransition(input: StageTransitionInput): StageTransition {
  const { stages, currentOrder, targetStageId, role, force, reason } = input;
  // Stages exist only in the lab module, so the role is read as a lab role.
  const canOverride = input.canOverride ?? can({ role, department: "LAB" }, "overrideStage");

  if (stages.length === 0) {
    return { ok: false, httpStatus: 500, message: "No stages are configured." };
  }

  const stage = stages.find((item) => item.id === targetStageId);
  if (!stage) {
    return { ok: false, httpStatus: 404, message: "Stage not found." };
  }

  // Checked before anything else about the order: no reason unlocks it.
  if (input.maxOrder !== undefined) {
    const limit = stages.filter((item) => item.sequenceOrder <= input.maxOrder!).at(-1);
    if (currentOrder > input.maxOrder) {
      return {
        ok: false,
        httpStatus: 409,
        message: `This sample is already past ${limit?.name ?? "your last stage"}; it moves on when its results are entered.`,
        code: STAGE_PAST_LIMIT,
      };
    }
    if (stage.sequenceOrder > input.maxOrder) {
      return {
        ok: false,
        httpStatus: 403,
        message: `You can move a sample up to ${limit?.name ?? "your last stage"}; ${stage.name} follows once its results are entered.`,
        code: STAGE_BEYOND_LIMIT,
      };
    }
  }

  // A role without the override sending force is simply held to the normal rules.
  const isCorrection = force === true && canOverride;
  if (isCorrection && !reason) {
    return {
      ok: false,
      httpStatus: 422,
      message: "A reason is required when overriding the stage order.",
    };
  }

  if (!isCorrection) {
    if (stage.sequenceOrder === currentOrder) {
      return {
        ok: false,
        httpStatus: 409,
        message: `Stage ${stage.name} has already been recorded for this sample.`,
        // Tagged: a queued scan the server saved before its answer timed out
        // comes back as exactly this when the phone sends it again, and the
        // phone must be able to tell "already done" from a real refusal.
        code: STAGE_ALREADY_RECORDED,
      };
    }
    if (stage.sequenceOrder < currentOrder) {
      return {
        ok: false,
        httpStatus: 409,
        message: `This sample has already passed ${stage.name}. Moving it back needs a correction with a reason.`,
      };
    }
    if (stage.sequenceOrder > currentOrder + 1) {
      const expected = stages.find((item) => item.sequenceOrder === currentOrder + 1);
      return {
        ok: false,
        httpStatus: 409,
        message: `This sample must complete ${expected?.name ?? "the previous stage"} first.`,
      };
    }
  }

  const lastStage = stages[stages.length - 1];
  const status: SampleStatus =
    stage.sequenceOrder >= lastStage.sequenceOrder ? "COMPLETED" : "IN_PROGRESS";

  return { ok: true, stage, isCorrection, status };
}
