import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { updateUserSchema } from "@/modules/system/validation";
import { USER_SELECT } from "@/modules/system/lib/user";
import { readJsonBody } from "@/core/lib/http/api-request";
import { requireManagedUser } from "@/modules/system/lib/managed-user";
import { canAssign } from "@/modules/system/lib/user-scope";

export const PATCH = route<{ id: string }>({ capability: "manageUsers" }, async ({ request, session, params }) => {
  const { id } = params;
  const body = updateUserSchema.parse(await readJsonBody(request));

  // An admin must not be able to lock themselves out of the system. Their
  // own account is never in their scope anyway; this says so plainly.
  if (id === session.userId) {
    throw new ApiError("You cannot change your own account here.", 400);
  }

  const target = await requireManagedUser(session, id);

  // The account as it would be after this change has to be one this
  // manager may hand out: no promoting a lab analyst into an admin, no
  // moving an exploration admin into the lab's staff.
  const role = body.role ?? target.role;
  const department = body.department !== undefined ? body.department : target.department;
  if (!canAssign(session, role, department)) {
    throw new ApiError("You cannot give this account that role in that department.", 403);
  }

  const user = await prisma.user.update({
    where: { id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.role !== undefined ? { role: body.role } : {}),
      ...(body.department !== undefined ? { department: body.department } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      ...(body.unlock ? { failedLoginAttempts: 0, lockedUntil: null } : {}),
    },
    select: USER_SELECT,
  });

  return jsonSuccess(user);
});

const HAS_HISTORY_MESSAGE = "This account has work history; deactivate it instead.";

/**
 * Deleting an account for good -- one made by mistake, or never used.
 *
 * Only while it has done no work: samples, stage logs, result edits and
 * audits, announcements and the exploration lists all point at who did them,
 * and that history must keep its names. Such an account is deactivated
 * instead. What belongs to the account alone -- its sessions, sign-in log
 * and face data -- goes with it (ON DELETE CASCADE).
 */
export const DELETE = route<{ id: string }>({ capability: "manageUsers" }, async ({ session, params }) => {
  const { id } = params;

  if (id === session.userId) {
    throw new ApiError("You cannot delete your own account.", 400);
  }

  await requireManagedUser(session, id);

  const { _count: work } = await prisma.user.findUniqueOrThrow({
    where: { id },
    select: {
      _count: {
        select: {
          createdSamples: true,
          deletedSamples: true,
          sampleLogs: true,
          labRecordEdits: true,
          labRecordAudits: true,
          faceEnrolled: true,
          faceConsentFor: true,
          totpRequestedFor: true,
          announcements: true,
          dataSourcesCreated: true,
          dataSourcesUpdated: true,
          crmStandardsCreated: true,
          crmStandardsUpdated: true,
          crmBlanksCreated: true,
          crmBlanksUpdated: true,
          crmDuplicatesCreated: true,
          crmDuplicatesUpdated: true,
          qcStandardRemarks: true,
        },
      },
    },
  });
  if (Object.values(work).some((count) => count > 0)) {
    throw new ApiError(HAS_HISTORY_MESSAGE, 409, "HAS_HISTORY");
  }

  try {
    await prisma.user.delete({ where: { id } });
  } catch (error) {
    // A reference the count above does not know about yet.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      throw new ApiError(HAS_HISTORY_MESSAGE, 409, "HAS_HISTORY");
    }
    throw error;
  }

  return jsonSuccess({ id });
});
