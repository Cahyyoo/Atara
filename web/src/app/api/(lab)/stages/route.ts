import { loadStages } from "@/modules/lab/lib/stages/stages-cache";
import { jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";

export const GET = route({ capability: "viewDashboard" }, async () => {
  const stages = await loadStages();

  // `private` keeps it out of any shared cache; asked for again each time, so
  // an edit shows at once. The server answers from its own (stages-cache.ts).
  const response = jsonSuccess(stages);
  response.headers.set("Cache-Control", "private, no-cache");
  return response;
});
