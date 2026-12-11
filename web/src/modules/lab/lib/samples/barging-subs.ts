/**
 * A barging sample -- non-production code BG -- is assayed as nine
 * sub-samples, three each of three kinds, never by itself:
 *
 *     LAM LIM BG 1/A4/42/153.3/29            the title, no results
 *       Sampel 200                           a heading, not a record
 *         (200-1) (200-2) (200-3)
 *       Sampel ORI
 *         (ORI-1) (ORI-2) (ORI-3)
 *       Sampel MC
 *         (MC-1) (MC-2) (MC-3)
 *
 * The headings are read from the sub codes rather than stored: a sub-sample
 * hangs one level under its sample, here as everywhere else.
 *
 * Kept pure, so the server, the screens and the tests read one rule.
 */

/** The non-production code that makes a sample a barging one. */
export const BARGING_CODE = "BG";

/** The headings, in the order the lab lists them. */
export const BARGING_GROUPS = ["200", "ORI", "MC"] as const;
export type BargingGroup = (typeof BARGING_GROUPS)[number];

const PER_GROUP = [1, 2, 3] as const;

/** The nine sub codes a barging sample is given. */
export const BARGING_SUB_CODES: readonly string[] = BARGING_GROUPS.flatMap((group) =>
  PER_GROUP.map((number) => `${group}-${number}`)
);

/** The heading a sub code stands under, or null when it is not one of the nine. */
export function bargingGroupOf(subCode: string | null | undefined): BargingGroup | null {
  if (!subCode || !BARGING_SUB_CODES.includes(subCode)) return null;
  return BARGING_GROUPS.find((group) => subCode.startsWith(`${group}-`)) ?? null;
}

/** Whether a record is a barging title: its results go on its subs, not on it. */
export function isBargingTitle(record: { subs?: readonly { subCode: string | null }[] }): boolean {
  return record.subs?.some((sub) => bargingGroupOf(sub.subCode) !== null) ?? false;
}

/** Sub-samples in the order they are listed: the nine as above, then the rest by code. */
export function compareSubCodes(a: string | null, b: string | null): number {
  const place = (code: string | null) => {
    const at = BARGING_SUB_CODES.indexOf(code ?? "");
    return at === -1 ? BARGING_SUB_CODES.length : at;
  };
  return place(a) - place(b) || (a ?? "").localeCompare(b ?? "");
}
