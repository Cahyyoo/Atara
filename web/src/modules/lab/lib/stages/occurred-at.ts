/**
 * When something done on a phone happened, as the server will record it.
 *
 * A phone with no signal, or a server that was down, keeps its work and sends
 * it later. The log should say when the sample was received or moved, not
 * when the queue drained -- but the phone's clock is the phone's, so it is
 * kept within reason:
 *
 * - nothing claimed (an ordinary live save): now;
 * - a time in the future, past a little drift: now;
 * - a time at or before the sample's latest log: just after that log, so the
 *   history still reads in the order it happened.
 */

/** How far ahead of the server a phone's clock may run before it is ignored. */
const ALLOWED_DRIFT_MS = 5 * 60 * 1000;

export function settleOccurredAt(
  claimed: Date | null | undefined,
  latestLogAt: Date | null | undefined,
  now: Date = new Date()
): Date {
  if (!claimed || Number.isNaN(claimed.getTime())) return now;
  if (claimed.getTime() > now.getTime() + ALLOWED_DRIFT_MS) return now;
  const at = claimed.getTime() > now.getTime() ? now : claimed;
  if (latestLogAt && at.getTime() <= latestLogAt.getTime()) {
    const after = new Date(latestLogAt.getTime() + 1000);
    return after.getTime() > now.getTime() ? now : after;
  }
  return at;
}
