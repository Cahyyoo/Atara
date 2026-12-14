import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { can } from "@/core/lib/auth/permissions";
import { readJsonBody } from "@/core/lib/http/api-request";
import { ACTIVE_LAB_RECORD } from "@/modules/lab/lib/samples/soft-delete";
import { refuseFinalized, refuseReported } from "@/modules/lab/lib/records/report-lock";
import { enqueueOdooDelete } from "@/modules/lab/lib/odoo/odoo-queue";

const deleteSubsSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(200),
});

/**
 * Removes sub-samples -- a fraction entered by mistake, or under the wrong
 * code. Whoever enters results made them, and whoever keeps the database can
 * tidy them; a sample itself is never removed here. A sub has no barcode or
 * scan history of its own, so it is deleted outright; the removal is written
 * into its parent's history. A control reading, a sample's no more than a sub
 * is, goes the same way, with nobody's history to write it into.
 */
export const DELETE = route({}, async ({ request, session }) => {
  if (!can(session, "enterResults") && !can(session, "editDatabase")) {
    throw new ApiError("Your role does not allow this action.", 403);
  }
  const { ids } = deleteSubsSchema.parse(await readJsonBody(request));

  const subs = await prisma.labRecord.findMany({
    where: {
      id: { in: ids },
      OR: [{ parentId: { not: null } }, { controlIdent: { not: null } }],
      ...ACTIVE_LAB_RECORD,
    },
    select: { id: true, parentId: true, subCode: true, labCode: true },
  });
  if (subs.length !== new Set(ids).size) {
    throw new ApiError("Only sub-samples can be removed here, and some of these are not.", 422);
  }

  await prisma.$transaction(async (tx) => {
    // A reported sample's results are final, its sub-samples' with them.
    await refuseFinalized(subs.map((sub) => sub.id), tx);
    await refuseReported(subs.map((sub) => sub.id), tx);
    await tx.labRecordAudit.createMany({
      data: subs.filter((sub) => sub.parentId !== null).map((sub) => ({
        labRecordId: sub.parentId!,
        changedById: session.userId,
        changes: { sub: { from: sub.labCode, to: null } } as Prisma.InputJsonObject,
        reason: `Sub sample (${sub.subCode}) removed`,
      })),
    });
    // Gone for good here, so gone from Odoo too: queued by id before the rows are.
    await enqueueOdooDelete(tx, subs);
    await tx.labRecord.deleteMany({ where: { id: { in: subs.map((sub) => sub.id) } } });
  });

  labDataChanged();
  return jsonSuccess({ removed: subs.length });
});
