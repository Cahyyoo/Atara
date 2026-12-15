import "server-only";

import { Prisma } from "@prisma/client";
import { prisma } from "@/core/lib/prisma";
import { ApiError } from "@/core/lib/http/api-response";
import { labRecordInclude, toLabRecordDTO, toLabRecordSampleSummary } from "@/modules/lab/lib/records/lab-record";
import {
  normalizeSampleKey,
  sampleIdentForms,
  sampleIdentKeys,
  subKey,
  legacyKeyReadings,
} from "@/modules/lab/lib/samples/sample-ident";
import { ACTIVE_SAMPLE_RELATION } from "@/modules/lab/lib/samples/soft-delete";
import { BARGING_MARKER_CODES, BARGING_SUB_CODES, bargingGroupOf } from "@/modules/lab/lib/samples/barging-subs";
import { bargingOptionId } from "@/modules/lab/lib/records/barging-rules";
import { ASSAY_KEYS } from "@/modules/lab/lib/records/assay-duplicates";
import { enqueueOdooDelete, enqueueOdooSync } from "@/modules/lab/lib/odoo/odoo-queue";

/**
 * Sub-samples: a fraction of a sample -- "LAM SAP S4/B24/3475.3 (-20)" --
 * assayed on its own.
 *
 * A sub is a lab record of its own that points at the record it was taken
 * from. It has no barcode and no place in the day's run of lab codes; its
 * Lab Code and Sample ID are its parent's with the code in brackets, and its
 * identity columns are copies of its parent's, kept in step, so every filter
 * and grouping that reads them works on subs without a join.
 */

/** The identity a sub copies from its parent. */
const INHERITED = {
  placeId: true,
  rockTypeId: true,
  nonProdId: true,
  pitId: true,
  sirId: true,
  bargingNo: true,
  sequenceNo: true,
  sampleNo: true,
  sackCount: true,
} as const satisfies Prisma.LabRecordSelect;

type Inherited = Prisma.LabRecordGetPayload<{ select: typeof INHERITED }>;

function inheritedOf(parent: Inherited): Inherited {
  return Object.fromEntries(Object.keys(INHERITED).map((key) => [key, parent[key as keyof Inherited]])) as Inherited;
}

/** A sub code as stored: what was in the brackets, upper-cased, spaces closed up. */
export function normalizeSubCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, " ");
}

/**
 * Creates the sub `code` under `parentId`, or finds the one already there:
 * pasting "(-20)" twice fills the same sub rather than making a second.
 */
export async function ensureSub(
  db: Prisma.TransactionClient,
  parentId: string,
  rawCode: string,
  userId: string
): Promise<{ id: string; created: boolean }> {
  const code = normalizeSubCode(rawCode);
  const existing = await db.labRecord.findUnique({
    where: { parentId_subCode: { parentId, subCode: code } },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false };

  const parent = await db.labRecord.findFirst({
    // A sub is never a parent: one level only.
    where: { id: parentId, parentId: null, ...ACTIVE_SAMPLE_RELATION },
    select: { ...INHERITED, labCode: true, shiftDate: true, sampleIdent: true },
  });
  if (!parent) throw new ApiError("The sample this sub belongs to no longer exists.", 404);

  const sub = await db.labRecord.create({
    data: {
      // A parent always has its code by now (a sub is found by the parent's
      // Sample ID); if not, the sub is given one with it (lab-code-assign.ts).
      labCode: parent.labCode ? subKey(parent.labCode, code) : null,
      shiftDate: parent.shiftDate,
      parentId,
      subCode: code,
      ...inheritedOf(parent),
      sampleIdent: parent.sampleIdent ? subKey(parent.sampleIdent, code) : null,
      updatedById: userId,
    },
    select: { id: true },
  });
  await db.labRecordAudit.create({
    data: {
      labRecordId: sub.id,
      changedById: userId,
      changes: { subCode: { from: null, to: code } } as Prisma.InputJsonObject,
      reason: "Sub sample created",
    },
  });
  await enqueueOdooSync(db, [sub.id]);
  return { id: sub.id, created: true };
}

/**
 * Creates the subs `wanted` names, by parent, leaving those already there --
 * the same sub `ensureSub` makes, for many at once: filling in the identity
 * of a whole page of barging samples makes nine for each.
 *
 * Returns how many were created.
 */
export async function createSubs(
  db: Prisma.TransactionClient,
  wanted: ReadonlyMap<string, readonly string[]>,
  userId: string
): Promise<number> {
  if (wanted.size === 0) return 0;
  const parents = await db.labRecord.findMany({
    // A sub is never a parent: one level only.
    where: { id: { in: [...wanted.keys()] }, parentId: null, ...ACTIVE_SAMPLE_RELATION },
    select: {
      ...INHERITED,
      id: true,
      labCode: true,
      shiftDate: true,
      sampleIdent: true,
      subs: { select: { subCode: true } },
    },
  });
  const rows = parents.flatMap((parent) => {
    const there = new Set(parent.subs.map((sub) => sub.subCode));
    const codes = new Set((wanted.get(parent.id) ?? []).map(normalizeSubCode));
    return [...codes]
      .filter((code) => !there.has(code))
      .map((code) => ({
        labCode: parent.labCode ? subKey(parent.labCode, code) : null,
        shiftDate: parent.shiftDate,
        parentId: parent.id,
        subCode: code,
        ...inheritedOf(parent),
        sampleIdent: parent.sampleIdent ? subKey(parent.sampleIdent, code) : null,
        updatedById: userId,
      }));
  });
  if (rows.length === 0) return 0;

  await db.labRecord.createMany({ data: rows });
  const made = new Set(rows.map((row) => `${row.parentId}|${row.subCode}`));
  const subs = (
    await db.labRecord.findMany({
      where: { parentId: { in: parents.map((parent) => parent.id) } },
      select: { id: true, parentId: true, subCode: true },
    })
  ).filter((sub) => made.has(`${sub.parentId}|${sub.subCode}`));
  await db.labRecordAudit.createMany({
    data: subs.map((sub) => ({
      labRecordId: sub.id,
      changedById: userId,
      changes: { subCode: { from: null, to: sub.subCode } } as Prisma.InputJsonObject,
      reason: "Sub sample created",
    })),
  });
  await enqueueOdooSync(db, subs.map((sub) => sub.id));
  return rows.length;
}

/** What somebody may have entered on a sub: one with any of it is never removed on its own. */
const ENTERED = [
  ...ASSAY_KEYS,
  "measurementMethod",
  "solutionId",
  "measurementFinished",
  "xrayInstrument",
  "wp",
  "w0",
  "wd",
  "remarks",
] as const;

const ENTERED_SELECT = Object.fromEntries(ENTERED.map((key) => [key, true])) as Record<(typeof ENTERED)[number], true>;

/**
 * Gives these samples the nine sub-samples of a barging one (barging-subs.ts)
 * once their identity says BG and composes a Sample ID, and takes them back
 * when it no longer does -- BG picked by mistake. Called by every write that
 * can change an identity, after their lab codes are given.
 *
 * A sample with results of its own was assayed the old way and is left alone;
 * so is a sub that already holds anything.
 */
export async function syncBargingSubs(
  db: Prisma.TransactionClient,
  recordIds: readonly string[],
  userId: string
): Promise<void> {
  if (recordIds.length === 0) return;
  const barging = await bargingOptionId(db);
  if (!barging) return;

  const records = await db.labRecord.findMany({
    where: {
      id: { in: [...new Set(recordIds)] },
      parentId: null,
      OR: [{ nonProdId: barging }, { subs: { some: { subCode: { in: [...BARGING_MARKER_CODES] } } } }],
    },
    select: {
      id: true,
      nonProdId: true,
      sampleIdent: true,
      ...ENTERED_SELECT,
      subs: { select: { id: true, subCode: true, labCode: true, ...ENTERED_SELECT } },
    },
  });

  const wanted = new Map<string, readonly string[]>();
  const unwanted: { id: string; parentId: string; subCode: string | null; labCode: string | null }[] = [];
  for (const record of records) {
    // Told by its ORI and MC subs: a (1) alone may be any sample's sub.
    const titled = record.subs.some((sub) => BARGING_MARKER_CODES.includes(sub.subCode ?? ""));
    const own = titled ? record.subs.filter((sub) => bargingGroupOf(sub.subCode) !== null) : [];
    if (record.nonProdId === barging) {
      const assayed = ASSAY_KEYS.some((key) => record[key] !== null);
      if (record.sampleIdent && !assayed && !titled) wanted.set(record.id, BARGING_SUB_CODES);
    } else {
      const empty = own.filter((sub) => ENTERED.every((key) => sub[key] === null));
      unwanted.push(...empty.map(({ id, subCode, labCode }) => ({ id, subCode, labCode, parentId: record.id })));
    }
  }

  await createSubs(db, wanted, userId);
  if (unwanted.length > 0) {
    await db.labRecordAudit.createMany({
      data: unwanted.map((sub) => ({
        labRecordId: sub.parentId,
        changedById: userId,
        changes: { sub: { from: sub.labCode, to: null } } as Prisma.InputJsonObject,
        reason: `Sub sample (${sub.subCode}) removed: no longer a barging sample`,
      })),
    });
    await enqueueOdooDelete(db, unwanted);
    await db.labRecord.deleteMany({ where: { id: { in: unwanted.map((sub) => sub.id) } } });
  }
}

/**
 * Brings the subs of these parents back in step after a parent's identity
 * changed: the same identity columns, and the parent's Sample ID with the
 * sub's code. Their ids are cleared first, all at once, so two subs trading
 * Sample IDs never meet on the unique index halfway.
 */
export async function syncSubs(db: Prisma.TransactionClient, parentIds: readonly string[]): Promise<void> {
  if (parentIds.length === 0) return;
  const parents = await db.labRecord.findMany({
    where: { id: { in: [...parentIds] }, subs: { some: {} } },
    select: { ...INHERITED, sampleIdent: true, subs: { select: { id: true, subCode: true } } },
  });
  const subs = parents.flatMap((parent) => parent.subs);
  if (subs.length === 0) return;

  await db.labRecord.updateMany({ where: { id: { in: subs.map((sub) => sub.id) } }, data: { sampleIdent: null } });
  for (const parent of parents) {
    for (const sub of parent.subs) {
      await db.labRecord.update({
        where: { id: sub.id },
        data: {
          ...inheritedOf(parent),
          sampleIdent: parent.sampleIdent && sub.subCode ? subKey(parent.sampleIdent, sub.subCode) : null,
        },
      });
    }
  }
  await enqueueOdooSync(db, subs.map((sub) => sub.id));
}

/** A parent record with its sample and its sub-samples, as a look-up needs it. */
export const PARENT_INCLUDE = labRecordInclude;

/** How many `sampleIdent` conditions one look-up query is given at a time. */
const KEY_TERMS_PER_QUERY = 1000;

export type Parent = Prisma.LabRecordGetPayload<{ include: typeof PARENT_INCLUDE }>;
type Sub = Parent["subs"][number];

/** A record as the paste screen shows it; a sub with its parent's sample. */
function toResolvedItem(record: Parent | Sub, parent: Parent) {
  return { ...toLabRecordDTO(record), sample: toLabRecordSampleSummary(parent.sample!) };
}

export type KeyResolution =
  | { key: string; status: "found"; record: ReturnType<typeof toResolvedItem> }
  | { key: string; status: "newSub"; parent: ReturnType<typeof toResolvedItem>; code: string }
  /** The Sample ID fits more than one sample once its sack count is left out. */
  | { key: string; status: "ambiguous" }
  | { key: string; status: "unknown" };

/**
 * What a key names once its sample is found: the sample itself, one of its
 * sub-samples by the bracketed code, or a sub-sample still to be made.
 */
export function resolveOnParent(key: string, parent: Parent, rawCode: string | null): KeyResolution {
  if (!rawCode) return { key, status: "found", record: toResolvedItem(parent, parent) };
  const code = normalizeSubCode(rawCode);
  const sub = parent.subs.find((candidate) => candidate.subCode === code);
  return sub
    ? { key, status: "found", record: toResolvedItem(sub, parent) }
    : { key, status: "newSub", parent: toResolvedItem(parent, parent), code };
}

/**
 * What each pasted Sample ID names, looked up across every live sample -- no
 * ticking needed.
 *
 * A key is read the way `normalizeSampleKey` reads it, so a space and a slash
 * are the same separator, and the sack count at the end may be left out:
 * "LAM/SAM/S2/PA4/B10/3778.1" finds "LAM SAM S2/PA4/B10/3778.1/25". A bracketed
 * code after it names a sub-sample of that sample -- the one already there,
 * or a new one. Where leaving the sacks out fits two samples, nothing is
 * guessed. Lab Codes are not matched on.
 */
export async function resolvePastedKeys(keys: readonly string[]): Promise<KeyResolution[]> {
  // A key the lab's sheet still writes with the old letters ("S3/PA4/B42") is
  // also looked for as the id is composed now, should it name nothing as it is.
  const read = keys.map((key) => {
    const normal = normalizeSampleKey(key);
    return { key, ...normal, readings: normal.base ? [normal.base, ...legacyKeyReadings(normal.base)] : [] };
  });
  const bases = [...new Set(read.flatMap((entry) => entry.readings))];

  // Narrowed in the database by prefix, decided here exactly: the stored id
  // is either one of the base's forms itself, or that form followed by the
  // record's own sack count -- never merely something that starts the same way.
  // The forms are asked for because a key is all-slash and the stored id is
  // not; `sampleIdentForms` says which few shapes the column could hold.
  const terms = [...new Set(bases.flatMap(sampleIdentForms))].flatMap((form) => [
    { sampleIdent: form },
    { sampleIdent: { startsWith: `${form}/` } },
  ]);

  // In chunks, because 500 keys is allowed and each brings up to four forms:
  // past a few thousand range conditions MySQL gives up on the unique index
  // and scans the table instead. A chunk is the size this OR has always been.
  const candidates: Parent[] = [];
  for (let at = 0; at < terms.length; at += KEY_TERMS_PER_QUERY) {
    candidates.push(
      ...(await prisma.labRecord.findMany({
        where: {
          parentId: null,
          ...ACTIVE_SAMPLE_RELATION,
          OR: terms.slice(at, at + KEY_TERMS_PER_QUERY),
        },
        include: PARENT_INCLUDE,
      }))
    );
  }

  const byBase = new Map<string, Parent[]>();
  for (const candidate of candidates) {
    // Read as keys rather than compared raw: the stored id writes its leading
    // group with spaces, and what is being matched is all-slash.
    for (const base of sampleIdentKeys(candidate.sampleIdent, candidate.sackCount)) {
      if (!bases.includes(base)) continue;
      const held = byBase.get(base) ?? [];
      if (!held.some((record) => record.id === candidate.id)) held.push(candidate);
      byBase.set(base, held);
    }
  }

  return read.map((entry): KeyResolution => {
    // The key as written first, then its old-letter readings, in order.
    const matches = entry.readings.map((base) => byBase.get(base) ?? []).find((found) => found.length > 0) ?? [];
    if (matches.length === 0) return { key: entry.key, status: "unknown" };
    if (matches.length > 1) return { key: entry.key, status: "ambiguous" };
    return resolveOnParent(entry.key, matches[0], entry.code);
  });
}
