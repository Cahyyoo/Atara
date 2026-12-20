import { normalizeSampleKey } from "@/modules/lab/lib/samples/sample-ident";

/**
 * A barging sample -- non-production code BG -- is assayed as nine
 * sub-samples, three each of three kinds, never by itself:
 *
 *     LAM LIM BG 1/A4/42/153.3/29            the title, no results
 *       Sampel DEFAULT                       a heading, not a record
 *         (1) (2) (3)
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

/**
 * A sub's code in a group: the default ones go by their number alone, (1) to
 * (3), so nobody has to write DEFAULT; the others by their kind, (ORI-1).
 */
function subCodeOf(group: BargingGroup, number: number): string {
  return group === "DEFAULT" ? String(number) : `${group}-${number}`;
}

const GROUP_OF_CODE = new Map<string, BargingGroup>(
  BARGING_GROUPS.flatMap((group) => PER_GROUP.map((number) => [subCodeOf(group, number), group] as const))
);

/** The nine sub codes a barging sample is given. */
export const BARGING_SUB_CODES: readonly string[] = [...GROUP_OF_CODE.keys()];

/**
 * The codes that tell a barging sample by its subs: ORI and MC. The default
 * ones are plain numbers, which any other sample's sub could be called too;
 * a barging sample is always given all nine at once.
 */
export const BARGING_MARKER_CODES: readonly string[] = BARGING_SUB_CODES.filter((code) => GROUP_OF_CODE.get(code) !== "DEFAULT");

/** The heading a sub code stands under, or null when it is not one of the nine. */
export function bargingGroupOf(subCode: string | null | undefined): BargingGroup | null {
  return (subCode && GROUP_OF_CODE.get(subCode)) || null;
}

/** Whether a record is a barging title: its results go on its subs, not on it. */
export function isBargingTitle(record: { subs?: readonly { subCode: string | null }[] }): boolean {
  return record.subs?.some((sub) => BARGING_MARKER_CODES.includes(sub.subCode ?? "")) ?? false;
}

/**
 * When a barging title counts as measured, having no time of its own: its
 * first sub with one, DEFAULT then ORI then MC. For showing only -- the
 * title itself still holds nothing.
 */
export function bargingMeasuredAt<T>(record: {
  subs?: readonly { subCode: string | null; measurementFinished: T | null }[];
}): T | null {
  if (!isBargingTitle(record)) return null;
  for (const code of BARGING_SUB_CODES) {
    const at = record.subs!.find((sub) => sub.subCode === code)?.measurementFinished;
    if (at != null) return at;
  }
  return null;
}

/** The three subs that carry the moisture content: (MC-1) to (MC-3). */
export const BARGING_MC_CODES: readonly string[] = BARGING_SUB_CODES.filter((code) => GROUP_OF_CODE.get(code) === "MC");

/**
 * Where a barging sample's moisture weighing is kept: its MC subs, the same
 * on all three, never its title or the other subs. Empty for any other
 * sample, which keeps the weighing on its own record.
 */
export function bargingMcSubs<T extends { subCode: string | null }>(record: { subs?: readonly T[] }): T[] {
  if (!isBargingTitle(record)) return [];
  return record.subs!.filter((sub) => BARGING_MC_CODES.includes(sub.subCode ?? ""));
}

type Weighing<W> = { wp: W | null; w0: W | null; wd: W | null };

/**
 * The weighing a sample shows the preparator: a barging sample's from its
 * first MC sub that has one, else -- weighed before the MC subs held it --
 * from its title; any other sample's from its own record.
 */
export function weighingOf<W>(
  record: Weighing<W> & { subs?: readonly (Weighing<W> & { subCode: string | null })[] }
): Weighing<W> {
  const weighed = bargingMcSubs(record).find((sub) => sub.wp != null || sub.w0 != null || sub.wd != null);
  const from = weighed ?? record;
  return { wp: from.wp, w0: from.w0, wd: from.wd };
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

/** Whether a sub code is written as one of the nine but is not: "ORI" without its number, "ORI-4" or "DEFAULT-4". */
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
 * The default ones are numbered (1) to (3): "(DEFAULT)" and "(DEFAULT-2)",
 * the names they had, are read as theirs, and a number written alone counts
 * as taken. A fourth stays (DEFAULT-4), refused like (ORI-4), rather than
 * becoming a sub called (4). A key with no bracket is left to the caller,
 * who knows whether it names a barging sample (barging-default-keys.ts).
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
    // A number alone is a default one's, already numbered -- or any other
    // sub's, (200) say: either way it is taken, and kept as written.
    const alone = /^\d+$/.test(code ?? "");
    const match = alone ? ["", "DEFAULT", code] : GROUP_CODE.exec(code ?? "");
    // The non-production code stands third, or sooner without a place or rock type.
    if (!match || (!anyBase && !base.split("/").slice(0, 3).includes(BARGING_CODE))) return null;
    return {
      slot: `${base}|${match[1]}`,
      group: match[1] as BargingGroup,
      number: match[2] ? Number(match[2]) : null,
      alone,
    };
  });

  const taken = new Map<string, Set<number>>();
  for (const entry of read) {
    if (!entry) continue;
    if (!taken.has(entry.slot)) taken.set(entry.slot, new Set());
    if (entry.number !== null) taken.get(entry.slot)!.add(entry.number);
  }
  const named = (group: BargingGroup, number: number) =>
    number <= PER_GROUP.length ? subCodeOf(group, number) : `${group}-${number}`;
  return keys.map((key, index) => {
    const entry = read[index];
    if (!entry || entry.alone) return key;
    let number = entry.number;
    if (number === null) {
      const numbers = taken.get(entry.slot)!;
      number = 1;
      while (numbers.has(number)) number += 1;
      numbers.add(number);
    }
    const code = named(entry.group, number);
    // Rewritten only where it reads otherwise: "(DEFAULT-2)" becomes "(2)".
    return normalizeSampleKey(key).code === code ? key : key.replace(/\([^()]*\)\s*$/, `(${code})`);
  });
}
