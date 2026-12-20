import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { can } from "@/core/lib/auth/permissions";
import { loadRecordHistory } from "@/modules/lab/lib/records/lab-record-history";
import { hidesSampleIdentFor } from "@/modules/lab/lib/settings/ident-visibility";

/**
 * One record's change history, newest first -- a sample's with its
 * sub-samples', each marked as such. For whoever reads results.
 */
export const GET = route<{ id: string }>({ capability: "viewRecordHistory" }, async ({ params, session }) => {
  const { id } = params;
  const entries = await loadRecordHistory(id, {
    includeDeleted: can(session, "viewDeletedRecords"),
    hideIdent: hidesSampleIdentFor(session),
  });
  if (!entries) throw new ApiError("Sample record not found.", 404);
  return jsonSuccess({ entries });
});
