import "server-only";

import type { KeyResolution } from "@/modules/lab/lib/records/sub-records";
import { numberBargingKeys } from "@/modules/lab/lib/samples/barging-subs";

/**
 * A pasted key with no bracket that names a barging sample means one of its
 * default sub-samples: the sample itself takes no results. So the lab writes
 * "BG/948/SL6/75" or "SPR.QLAB.20261212.007" three times, the way the
 * instrument names them, and the three land on (1), (2) and (3) in order.
 *
 * Done after the keys are resolved, as only then is it known which sample is
 * a barging one -- a Lab Code does not say. Only the keys that change are
 * resolved again, into `resolved`. Returns the keys, one per row.
 */
export async function routeBareTitleKeys(
  sampleKeys: readonly string[],
  resolved: Map<string, KeyResolution>,
  titles: ReadonlySet<string>,
  resolve: (keys: readonly string[]) => Promise<KeyResolution[]>,
  anyBase: boolean
): Promise<string[]> {
  const onTitle = (key: string) => {
    const match = resolved.get(key);
    return !key.trimEnd().endsWith(")") && match?.status === "found" && titles.has(match.record.id);
  };
  if (!sampleKeys.some(onTitle)) return [...sampleKeys];

  const routed = numberBargingKeys(
    sampleKeys.map((key) => (onTitle(key) ? `${key.trim()} (DEFAULT)` : key)),
    { anyBase }
  );
  const fresh = [...new Set(routed.filter((key, index) => key !== sampleKeys[index]))];
  for (const entry of await resolve(fresh)) resolved.set(entry.key, entry);
  return routed;
}
