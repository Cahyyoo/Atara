import { jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { labDataVersion } from "@/modules/lab/lib/live/lab-data";

/**
 * Whether the lab's data has changed: a version to compare with the one held.
 * Every open page asks every few seconds, so it reads no lab table at all.
 */
export const GET = route({ capability: "viewDashboard" }, async () => {
  const response = jsonSuccess({ version: labDataVersion() });
  response.headers.set("Cache-Control", "no-store");
  return response;
});
