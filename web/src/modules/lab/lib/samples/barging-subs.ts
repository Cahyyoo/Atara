import { normalizeSampleKey } from "@/modules/lab/lib/samples/sample-ident";

/**
 * A barging sample -- non-production code BG -- is assayed as nine
 * sub-samples, three each of three kinds, never by itself:
 *
 *     LAM LIM BG 1/A4/42/153.3/29            the title, no results
 *       Sampel DEFAULT                       a heading, not a record
 *         (DEFAULT-1) (DEFAULT-2) (DEFAULT-3)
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
export const BARGING_GROUPS = ["DEFAULT", "ORI", "MC"] as const;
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

const GROUP_CODE = new RegExp(`^(${BARGING_GROUPS.join("|")})(?:-(\\d+))?$`);

/** Whether a sub code is written as one of the nine but is not: "ORI" without its number, or "ORI-4". */
export function isBargingCodeOutOfRange(subCode: string): boolean {
  return GROUP_CODE.test(subCode) && !BARGING_SUB_CODES.includes(subCode);
}

/**
 * The Sample IDs of a sheet, with the number each barging sub-sample goes by.
 *
 * The instrument's sheet names the three measurements of a kind alike, one
 * under the other -- "MOL BG/936/44 (ORI)" three times -- so they are told
 * apart by their order: (ORI-1), (ORI-2), (ORI-3). A number somebody wrote
 * themselves is kept and passed over. A fourth becomes (ORI-4), which the
 * import refuses, rather than landing on the third.
 *
 * Every other id comes back as it is: one that is not a barging sample's, or
 * whose code is any other sub-sample's. Read again, the answer is the same.
 *
 * `anyBase` is for keys that are Lab Codes, which do not carry the BG a
 * Sample ID does: there every DEFAULT, ORI or MC written without its number
 * is numbered, whichever sample it is under.
 */
export function numberBargingKeys(keys: readonly string[], { anyBase = false }: { anyBase?: boolean } = {}): string[] {
  const read = keys.map((key) => {
    // The bracket first: it is what most ids do not have.
    if (!key.trimEnd().endsWith(")")) return null;
    const { base, code } = normalizeSampleKey(key);
    const match = GROUP_CODE.exec(code ?? "");
    // The non-production code stands third, or sooner without a place or rock type.
    if (!match || (!anyBase && !base.split("/").slice(0, 3).includes(BARGING_CODE))) return null;
    return { slot: `${base}|${match[1]}`, group: match[1], number: match[2] ? Number(match[2]) : null };
  });

  const taken = new Map<string, Set<number>>();
  for (const entry of read) {
    if (!entry) continue;
    if (!taken.has(entry.slot)) taken.set(entry.slot, new Set());
    if (entry.number !== null) taken.get(entry.slot)!.add(entry.number);
  }
  return keys.map((key, index) => {
    const entry = read[index];
    if (!entry || entry.number !== null) return key;
    const numbers = taken.get(entry.slot)!;
    let number = 1;
    while (numbers.has(number)) number += 1;
    numbers.add(number);
    return key.replace(/\([^()]*\)\s*$/, `(${entry.group}-${number})`);
  });
}
