/**
 * For tests that read a route's source to check who may call it: a route
 * either calls the guard itself or declares it to `route()` (api-route.ts),
 * and both mean the same thing.
 */

/** Matches a route source guarded by `capability`, whichever way it asks. */
export function guard(capability: string): RegExp {
  return new RegExp(String.raw`requireCapability\(request, "${capability}"\)|capability: "${capability}"`);
}

/** How many handlers in a route source are guarded by `capability`. */
export function guardCount(source: string, capability: string): number {
  return source.match(new RegExp(guard(capability).source, "g"))?.length ?? 0;
}
