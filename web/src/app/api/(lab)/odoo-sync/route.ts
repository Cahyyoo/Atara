import { z } from "zod";
import { ApiError, jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { readJsonBody } from "@/core/lib/http/api-request";
import { enqueueAllForOdoo } from "@/modules/lab/lib/odoo/odoo-queue";
import { getOdooSyncStatus, testOdooConnection } from "@/modules/lab/lib/odoo/odoo-status";
import { isOdooConfigured } from "@/modules/lab/lib/odoo/odoo-config";

const actionSchema = z.object({ action: z.enum(["test", "resyncAll"]) }).strict();

/** How the sending of lab records to Odoo stands. */
export const GET = route({ capability: "manageOdooSync" }, async () => {
  return jsonSuccess(await getOdooSyncStatus());
});

/**
 * "test": signs in to Odoo and counts its lab records. "resyncAll": queues
 * every lab record, for the first sync or to catch up.
 */
export const POST = route({ capability: "manageOdooSync" }, async ({ request }) => {
  const { action } = actionSchema.parse(await readJsonBody(request));
  if (!isOdooConfigured()) {
    throw new ApiError("Odoo is not configured on this server (ODOO_URL, ODOO_DB, ODOO_USERNAME, ODOO_API_KEY).", 409);
  }
  if (action === "resyncAll") return jsonSuccess({ queued: await enqueueAllForOdoo() });
  try {
    return jsonSuccess(await testOdooConnection());
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : String(error), 502);
  }
});
