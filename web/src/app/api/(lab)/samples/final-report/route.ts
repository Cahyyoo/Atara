import { prisma } from "@/core/lib/prisma";
import { jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { readJsonBody } from "@/core/lib/http/api-request";
import { reportSamplesSchema } from "@/modules/lab/validation/samples";
import { advanceToFinalReport } from "@/modules/lab/lib/stages/stage-auto";
import { labDataChanged } from "@/modules/lab/lib/live/lab-data";

/**
 * The Database team marking samples as done with: from REPORT to FINAL
 * REPORT, one or many at once. Only those in REPORT move; the rest are counted
 * as skipped. Taking one back is the lab admin's stage correction.
 */
export const POST = route({ capability: "finalizeSamples" }, async ({ request, session }) => {
  const ids = [...new Set(reportSamplesSchema.parse(await readJsonBody(request)).ids)];

  // Up to 200 samples, each claimed by a write of its own.
  const moved = await prisma.$transaction((tx) => advanceToFinalReport(tx, ids, session.userId), { timeout: 30_000 });

  if (moved.length > 0) labDataChanged();
  return jsonSuccess({ moved: moved.length, skipped: ids.length - moved.length });
});
