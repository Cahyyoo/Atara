import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { resolveLabRecordsSchema } from "@/modules/lab/validation/records";
import { readJsonBody } from "@/core/lib/http/api-request";
import { resolvePastedKeys } from "@/modules/lab/lib/records/sub-records";
import { hidesSampleIdentFor } from "@/modules/lab/lib/settings/ident-visibility";

/**
 * What the Sample IDs of a pasted sheet name, across every live record -- so
 * results can be pasted without ticking their rows first. The sack count may
 * be left out. Each key comes back found, a new sub-sample of a record that
 * exists, ambiguous, or unknown; nothing is written.
 */
export const POST = route({ capability: "enterResults" }, async ({ request, session }) => {
  // Matching by Sample ID would confirm which ids exist: analysts match by Lab Code.
  if (hidesSampleIdentFor(session)) {
    throw new ApiError("Match the rows by Kode Lab: the Sample ID is not available to this role.", 403, "ident-hidden");
  }
  const body = resolveLabRecordsSchema.parse(await readJsonBody(request));
  return jsonSuccess({ results: await resolvePastedKeys(body.keys) });
});
