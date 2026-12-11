import { prisma } from "@/core/lib/prisma";
import { jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { readJsonBody } from "@/core/lib/http/api-request";
import { reportSamplesSchema } from "@/modules/lab/validation/samples";
import { advanceToReport } from "@/modules/lab/lib/stages/stage-auto";
import { invalidateAnalytics } from "@/modules/lab/lib/analytics/analytics-cache";

/**
 * The analyst moving samples on from ANALISA to REPORT, one or many at once.
 * Only those in ANALISA move; the rest are counted as skipped, so a tick on a
 * sample somebody else has just moved is no reason to refuse the others.
 */
export const POST = route({ capability: "reportSamples" }, async ({ request, session }) => {
  const ids = [...new Set(reportSamplesSchema.parse(await readJsonBody(request)).ids)];

  // Up to 200 samples, each claimed by a write of its own.
  const moved = await prisma.$transaction((tx) => advanceToReport(tx, ids, session.userId), { timeout: 30_000 });

  if (moved.length > 0) invalidateAnalytics();
  return jsonSuccess({ moved: moved.length, skipped: ids.length - moved.length });
});
