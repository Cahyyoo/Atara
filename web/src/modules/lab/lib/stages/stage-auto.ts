import "server-only";

import type { Prisma } from "@prisma/client";
import { loadStages } from "@/modules/lab/lib/stages/stages-cache";
import { FINAL_REPORT_STAGE_KEY, REPORT_STAGE_KEY } from "@/modules/lab/lib/stages/stages";
import { ASSAY_KEYS } from "@/modules/lab/lib/records/assay-duplicates";
import { enqueueOdooSyncForSamples } from "@/modules/lab/lib/odoo/odoo-queue";

/** The stage a sample is in once its results are entered. */
export const RESULTS_STAGE_KEY = "ANALYSIS";

/** The log line an automatic move leaves, where a scan would leave the preparator's note. */
export const RESULTS_STAGE_NOTE = "Otomatis: hasil assay disimpan";

/** The stage a sample is in once its identity is filled in, and the line that move leaves. */
export const RECEIVED_STAGE_KEY = "RECEIVED";
export const RECEIVED_STAGE_NOTE = "Otomatis: identitas disimpan";

/** Whether a set of changes (field name → anything) touches an assay result. */
export function touchesAssay(changes: Record<string, unknown>): boolean {
  return ASSAY_KEYS.some((key) => key in changes);
}

/**
 * Moves the samples of these records to ANALISA once results are saved for
 * them: a sub's results move the sample it was taken from. Only forward -- a
 * sample already in ANALISA or past it (REPORT, FINAL REPORT) stays where it is -- and only
 * for records that still hold a result after the save.
 *
 * Runs inside the save's transaction, so the results and the move commit
 * together. Written like a scan (applyStageMove): only if the sample is still
 * on the stage it was read on, with a log line naming who saved the results.
 *
 * Returns the ids of the samples moved.
 */
export async function advanceToAnalysis(
  tx: Prisma.TransactionClient,
  labRecordIds: readonly string[],
  userId: string
): Promise<string[]> {
  if (labRecordIds.length === 0) return [];
  const stages = await loadStages();
  const target = stages.find((stage) => stage.key === RESULTS_STAGE_KEY);
  if (!target) return [];

  const records = await tx.labRecord.findMany({
    where: { id: { in: [...new Set(labRecordIds)] }, OR: ASSAY_KEYS.map((key) => ({ [key]: { not: null } })) },
    select: { sampleId: true, parent: { select: { sampleId: true } } },
  });
  const sampleIds = [
    ...new Set(records.flatMap((record) => record.sampleId ?? record.parent?.sampleId ?? [])),
  ];
  if (sampleIds.length === 0) return [];

  const samples = await tx.sample.findMany({
    where: {
      id: { in: sampleIds },
      deletedAt: null,
      OR: [{ currentStageId: null }, { currentStage: { sequenceOrder: { lt: target.sequenceOrder } } }],
    },
    select: { id: true, currentStageId: true },
  });

  return moveSamples(tx, samples, target, userId, RESULTS_STAGE_NOTE);
}

/**
 * The preparator filling in a sample's identity on the phone: one that has
 * not been on any stage yet is received with it, the scan to DITERIMA no
 * longer a step of its own. One already on a stage stays there.
 *
 * Returns the ids of the samples moved.
 */
export async function advanceToReceived(
  tx: Prisma.TransactionClient,
  sampleIds: readonly string[],
  userId: string,
  /** When it was received, for a save a phone queued (occurred-at.ts). Now otherwise. */
  at?: Date
): Promise<string[]> {
  const target = (await loadStages()).find((stage) => stage.key === RECEIVED_STAGE_KEY);
  if (!target || sampleIds.length === 0) return [];
  const samples = await tx.sample.findMany({
    where: { id: { in: [...sampleIds] }, currentStageId: null, deletedAt: null },
    select: { id: true, currentStageId: true },
  });
  return moveSamples(tx, samples, target, userId, RECEIVED_STAGE_NOTE, at);
}

/**
 * The analyst's own move: these samples from ANALISA to REPORT. One on any
 * other stage, or deleted, is left where it is.
 *
 * Returns the ids of the samples moved.
 */
export async function advanceToReport(
  tx: Prisma.TransactionClient,
  sampleIds: readonly string[],
  userId: string
): Promise<string[]> {
  return advanceBetween(tx, sampleIds, RESULTS_STAGE_KEY, REPORT_STAGE_KEY, userId);
}

/**
 * The Database team's own move: these samples from REPORT to FINAL REPORT,
 * where all their data is locked. One on any other stage, or deleted, is left
 * where it is.
 *
 * Returns the ids of the samples moved.
 */
export async function advanceToFinalReport(
  tx: Prisma.TransactionClient,
  sampleIds: readonly string[],
  userId: string
): Promise<string[]> {
  return advanceBetween(tx, sampleIds, REPORT_STAGE_KEY, FINAL_REPORT_STAGE_KEY, userId);
}

/** Moves those of these samples that are on one stage to another. */
async function advanceBetween(
  tx: Prisma.TransactionClient,
  sampleIds: readonly string[],
  fromKey: string,
  toKey: string,
  userId: string
): Promise<string[]> {
  const stages = await loadStages();
  const from = stages.find((stage) => stage.key === fromKey);
  const target = stages.find((stage) => stage.key === toKey);
  if (!from || !target) return [];

  const samples = await tx.sample.findMany({
    where: { id: { in: [...sampleIds] }, currentStageId: from.id, deletedAt: null },
    select: { id: true, currentStageId: true },
  });
  return moveSamples(tx, samples, target, userId, null);
}

/** Puts samples on a stage, each only if it is still on the one it was read on, and logs it. */
async function moveSamples(
  tx: Prisma.TransactionClient,
  samples: readonly { id: string; currentStageId: string | null }[],
  target: { id: string },
  userId: string,
  notes: string | null,
  at?: Date
): Promise<string[]> {
  const isLast = (await loadStages()).at(-1)?.id === target.id;
  const now = at ?? new Date();
  const moved: string[] = [];
  for (const sample of samples) {
    const claimed = await tx.sample.updateMany({
      where: { id: sample.id, currentStageId: sample.currentStageId, deletedAt: null },
      data: { currentStageId: target.id, status: isLast ? "COMPLETED" : "IN_PROGRESS", stageEnteredAt: now },
    });
    // Moved by a scan in the meantime: that scan's stage stands.
    if (claimed.count > 0) moved.push(sample.id);
  }
  if (moved.length === 0) return [];

  await tx.sampleLog.createMany({
    data: moved.map((sampleId) => ({
      sampleId,
      stageId: target.id,
      preparatorId: userId,
      isCorrection: false,
      notes,
      scannedAt: now,
    })),
  });
  await enqueueOdooSyncForSamples(tx, moved);
  return moved;
}
