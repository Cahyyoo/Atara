import { jsonSuccess } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { loadOfflinePack } from "@/modules/lab/lib/samples/offline-pack";
import { hidesSampleIdent } from "@/modules/lab/lib/settings/ident-visibility";

/**
 * The preparator's phone's copy of every live sample, for working with no
 * signal or with the server down (offline-pack.ts). `?since=` the last
 * `generatedAt` answers only what changed; anything unreadable there is
 * answered with the whole pack.
 */
export const GET = route({ capability: "scanSamples" }, async ({ request, session }) => {
  const raw = request.nextUrl.searchParams.get("since");
  const since = raw ? new Date(raw) : undefined;
  const valid = since && !Number.isNaN(since.getTime()) && since.getTime() <= Date.now() ? since : undefined;
  const pack = await loadOfflinePack({ since: valid, hide: await hidesSampleIdent(session) });
  return jsonSuccess(pack);
});
