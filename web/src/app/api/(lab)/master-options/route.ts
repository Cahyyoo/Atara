import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, handleApiError, ApiError } from "@/core/lib/http/api-response";
import { requireCapability } from "@/core/lib/http/api-auth";
import { route } from "@/core/lib/http/api-route";
import { can } from "@/core/lib/auth/permissions";
import { createMasterOptionSchema, listMasterOptionsQuerySchema } from "@/modules/lab/validation/master";
import { masterOptionCount, toMasterOptionDTO } from "@/modules/lab/lib/master/master-option";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";
import { loadMasterOptions } from "@/modules/lab/lib/master/master-options-cache";
import { readJsonBody } from "@/core/lib/http/api-request";

/** A brand new option cannot be referenced yet, so its counts are all zero. */
const EMPTY_COUNT = {
  placeRecords: 0,
  rockTypeRecords: 0,
  nonProdRecords: 0,
  pitRecords: 0,
  sirRecords: 0,
};

/**
 * Everyone picking from a dropdown needs to read these. Adding a code is open
 * to whoever fills in identities, sub-sample codes aside; changing or
 * removing one is for admins.
 */
export async function GET(request: NextRequest) {
  try {
    // Lab data: only the people who work in the lab module.
    await requireCapability(request, "viewDashboard");

    const { searchParams } = new URL(request.url);
    const query = listMasterOptionsQuerySchema.parse({
      kind: searchParams.get("kind") ?? undefined,
      activeOnly: searchParams.get("activeOnly") ?? undefined,
      withUsage: searchParams.get("withUsage") ?? undefined,
    });

    // The usage counts are the expensive part and only one screen shows
    // them; the plain list is what every dropdown reads, and it is cached.
    if (!query.withUsage) {
      const options = await loadMasterOptions(query);
      const response = jsonSuccess({ options: options.map(toMasterOptionDTO) });
      response.headers.set("Cache-Control", "private, no-cache");
      return response;
    }

    const where: Prisma.MasterOptionWhereInput = {};
    if (query.kind) {
      where.kind = query.kind;
    }
    if (query.activeOnly) {
      where.isActive = true;
    }

    const options = await prisma.masterOption.findMany({
      where,
      include: masterOptionCount,
      orderBy: [{ kind: "asc" }, { sortOrder: "asc" }, { code: "asc" }],
    });

    return jsonSuccess({ options: options.map(toMasterOptionDTO) });
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = route({ capability: "addMasterOption" }, async ({ request, session }) => {
  const body = createMasterOptionSchema.parse(await readJsonBody(request));

  // The sub-sample list is the lab admin's: it is what "Sub Control" makes.
  if (body.kind === "SUB" && !can(session, "manageMasterData")) {
    throw new ApiError("Only the lab admin can change the sub-sample list.", 403);
  }

  const code = body.code.toUpperCase();
  const existing = await prisma.masterOption.findUnique({
    where: { kind_code: { kind: body.kind, code } },
    select: { id: true },
  });
  if (existing) {
    throw new ApiError("That code already exists in this list.", 409);
  }

  const option = await prisma.masterOption.create({
    data: {
      kind: body.kind,
      code,
      label: body.label ?? null,
      sortOrder: body.sortOrder ?? 0,
    },
  });

  labDataChanged();
  return jsonSuccess(toMasterOptionDTO({ ...option, _count: EMPTY_COUNT }), 201);
});
