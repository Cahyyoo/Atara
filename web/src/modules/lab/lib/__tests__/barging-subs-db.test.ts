import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { BARGING_SUB_CODES } from "@/modules/lab/lib/samples/barging-subs";
import { applyBulkIdentity } from "@/modules/lab/lib/records/bulk-identity";

/**
 * Sub-samples made while filling in an identity, against the real database
 * (skipped when there is none):
 *  - the codes a preparator ticks on the phone become subs of the sample;
 *  - a BG sample gets its nine by itself, and is a title: results go on the
 *    subs, which may read like nobody else's.
 */

// Keyed by Sample ID, as for a role that is shown it: the analyst's own
// import is keyed by Lab Code (analyst-ident-hidden-db.test.ts).
const session = { userId: "", name: "Barging test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { GET: readIdentity, PATCH: editIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");
const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");
const { PATCH: editRecord } = await import("@/app/api/(lab)/lab-records/[id]/route");
const { GET: listRecords } = await import("@/app/api/(lab)/lab-records/route");

function json(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });

const identity = async (code: string, body: unknown) =>
  answer(await editIdentity(json(`/api/samples/${code}/identity`, "PATCH", body), { params: Promise.resolve({ code }) }));
const save = async (body: unknown) => answer(await bulk(json("/api/lab-records/bulk", "PATCH", body)));
const sheet = async (csv: string, extra = {}) =>
  answer(await importSheet(json("/api/lab-records/import", "POST", { csv, ...extra })));

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[barging-subs-db] skipped: no database reachable");
}

describe.skipIf(!reachable)("sub-samples made with the identity", () => {
  const tag = `BR${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { samples: [] as string[], options: [] as string[], user: "" };
  let placeId = "";
  let bargingId = "";
  let otherId = "";
  let seq = 0;

  async function option(kind: "PLACE" | "NON_PROD", code: string) {
    const found = await prisma.masterOption.findUnique({ where: { kind_code: { kind, code } } });
    if (found) return found.id;
    const made = await prisma.masterOption.create({ data: { kind, code } });
    created.options.push(made.id);
    return made.id;
  }

  /** A barcode with no identity yet. */
  async function barcode(record: Record<string, unknown> = {}) {
    seq += 1;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${seq}`,
        createdById: created.user,
        labRecord: { create: { shiftDate: new Date("2000-12-17T00:00:00Z"), ...record } },
      },
      include: { labRecord: true },
    });
    created.samples.push(sample.id);
    return { code: sample.sampleCode, id: sample.labRecord!.id, no: seq };
  }
  const parts = (sample: { no: number }, nonProdId: string | null = bargingId) => ({
    placeId,
    nonProdId,
    bargingNo: tag,
    sequenceNo: String(sample.no),
  });
  /** A barging sample with its nine subs. */
  async function barging() {
    const sample = await barcode();
    expect((await identity(sample.code, parts(sample))).status).toBe(200);
    return { ...sample, subs: await subsOf(sample.id) };
  }
  const subsOf = (parentId: string) =>
    prisma.labRecord.findMany({ where: { parentId }, orderBy: { createdAt: "asc" } });
  const codesOf = async (parentId: string) => (await subsOf(parentId)).map((sub) => sub.subCode).sort();
  const NINE = [...BARGING_SUB_CODES].sort();
  /** Results nobody else has: the database holds real ones. */
  let unique = 0;
  const results = () => ({ ni: Number((1.1 + (++unique + (Date.now() % 10_000) * 100) / 1e9).toFixed(9)), fe: 22.5, co: 0.0101 });

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Analyst`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" as const },
    });
    created.user = user.id;
    session.userId = user.id;
    placeId = await option("PLACE", "MOL");
    bargingId = await option("NON_PROD", "BG");
    otherId = await option("NON_PROD", "TP");
  });

  afterAll(async () => {
    const mine = { sampleId: { in: created.samples } };
    const records = await prisma.labRecord.findMany({
      where: { OR: [mine, { parent: mine }] },
      select: { id: true, labCode: true },
    });
    const ids = records.map((record) => record.id);
    // The subs removed along the way left a "delete" of their own in the queue.
    const codes = records.flatMap((record) => (record.labCode ? [`${record.labCode} (`] : []));
    const removed = await prisma.odooSyncQueue.findMany({
      where: { action: "delete", OR: codes.map((code) => ({ labCode: { startsWith: code } })) },
      select: { labRecordId: true },
    });
    ids.push(...removed.map((row) => row.labRecordId));
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.user.deleteMany({ where: { id: created.user } });
    await prisma.masterOption.deleteMany({ where: { id: { in: created.options } } });
  });

  describe("ticked on the phone", () => {
    it("are made with the identity, named after it", async () => {
      const sample = await barcode();
      const saved = await identity(sample.code, { ...parts(sample, null), subs: ["-20", " rep "] });
      expect(saved.status).toBe(200);

      const parent = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
      const subs = await subsOf(sample.id);
      expect(subs.map((sub) => sub.subCode).sort()).toEqual(["-20", "REP"]);
      for (const sub of subs) {
        expect(sub.sampleIdent).toBe(`${parent.sampleIdent} (${sub.subCode})`);
        expect(sub.labCode).toBe(`${parent.labCode} (${sub.subCode})`);
        expect(sub.placeId).toBe(placeId);
      }
    });

    it("are made too when nothing else changes, and never twice", async () => {
      const sample = await barcode();
      await identity(sample.code, parts(sample, null));
      expect((await identity(sample.code, { ...parts(sample, null), subs: ["80"] })).body.data.changed).toBe(true);
      const again = await identity(sample.code, { ...parts(sample, null), subs: ["80", "80"] });
      expect(again.body.data.changed).toBe(false);
      expect(await codesOf(sample.id)).toEqual(["80"]);

      const read = await answer(
        await readIdentity(new NextRequest(`http://localhost/api/samples/${sample.code}/identity`), {
          params: Promise.resolve({ code: sample.code }),
        })
      );
      expect(read.body.data.subs).toEqual(["80"]);
    });

    it("are not made on a dry run", async () => {
      const sample = await barcode();
      await identity(sample.code, { ...parts(sample, null), subs: ["80"], dryRun: true });
      expect(await codesOf(sample.id)).toEqual([]);
    });
  });

  describe("of a barging sample", () => {
    it("are the nine, made once, with the Sample ID and lab code of the sample", async () => {
      const sample = await barging();
      const parent = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
      expect(await codesOf(sample.id)).toEqual(NINE);
      expect(parent.labCode).not.toBeNull();
      for (const sub of sample.subs) {
        expect(sub.sampleIdent).toBe(`${parent.sampleIdent} (${sub.subCode})`);
        expect(sub.labCode).toBe(`${parent.labCode} (${sub.subCode})`);
      }

      await identity(sample.code, { ...parts(sample), sackCount: 12 });
      expect(await codesOf(sample.id)).toEqual(NINE);
    });

    it("are made without a place, which a Sample ID does not need", async () => {
      const sample = await barcode();
      await identity(sample.code, { ...parts(sample), placeId: null });
      const title = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
      expect(title.sampleIdent).toMatch(/^BG\//);
      expect(title.labCode).not.toBeNull();
      expect(await codesOf(sample.id)).toEqual(NINE);
    });

    it("are made for many samples identified at once on the website", async () => {
      const samples = [await barcode(), await barcode()];
      await applyBulkIdentity({
        groups: samples.map((sample) => ({ ids: [sample.id], set: parts(sample) })),
        userId: created.user,
      });
      for (const sample of samples) expect(await codesOf(sample.id)).toEqual(NINE);
    });

    it("are taken back when BG was a mistake, but for one that holds results", async () => {
      const sample = await barging();
      const kept = sample.subs.find((sub) => sub.subCode === "ORI-1")!;
      await prisma.labRecord.update({ where: { id: kept.id }, data: { ni: 1.5 } });
      await identity(sample.code, { nonProdId: otherId });
      expect(await codesOf(sample.id)).toEqual(["ORI-1"]);
    });

    it("are not made under a sample assayed the old way", async () => {
      const sample = await barcode({ ni: 1.5 });
      await identity(sample.code, parts(sample));
      expect(await codesOf(sample.id)).toEqual([]);
    });
  });

  describe("results of a barging sample", () => {
    it("go on its subs, never on the title", async () => {
      const sample = await barging();
      const onTitle = await save({ records: [{ id: sample.id, ...results() }] });
      expect(onTitle.status).toBe(422);
      const parent = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
      expect(parent.ni).toBeNull();

      // Its Sample ID alone names its first default sub, (1).
      const preview = await sheet(`Sample ID,Ni\n${parent.sampleIdent},1.5\n${parent.sampleIdent} (ORI-1),1.5`);
      expect(preview.body.data.rows.map((row: { status: string; labCode: string }) => [row.status, row.labCode])).toEqual([
        ["update", `${parent.sampleIdent} (1)`],
        ["update", `${parent.sampleIdent} (ORI-1)`],
      ]);

      expect((await save({ records: [{ id: sample.subs[0].id, ...results() }] })).status).toBe(200);
    });

    it("take the instrument's sheet, three rows of a kind under one name", async () => {
      const sample = await barging();
      const { sampleIdent } = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
      const rows = ["Default", "ORI", "MC"].flatMap((kind) =>
        [1, 2, 3].map((n) => ({ code: kind === "Default" ? `${n}` : `${kind}-${n}`, name: `${sampleIdent} (${kind})`, ...results() }))
      );
      const line = (row: { name: string; ni: number; fe: number; co: number }) => `${row.name}\t9/11/2026 14:04\t${row.ni}\t${row.fe}\t${row.co}`;
      const csv = ["Sample ID\tMeasurement Finished\tNi (%)\tFe (%)\tCo (%)", ...rows.map(line)].join("\n");

      // A fourth of a kind is not one of the nine.
      const fourth = await sheet(`${csv}\n${line({ ...rows[0], ...results() })}`);
      expect(fourth.body.data.rows.at(-1)).toMatchObject({ status: "invalid", field: "sampleIdent" });

      const applied = await sheet(csv, { apply: true });
      expect(applied.status).toBe(200);
      expect(applied.body.data.summary).toMatchObject({ update: 9, create: 0, invalid: 0 });
      const subs = await subsOf(sample.id);
      expect(subs).toHaveLength(9);
      for (const row of rows) expect(Number(subs.find((sub) => sub.subCode === row.code)!.ni)).toBe(row.ni);
    });

    it("take rows with no bracket on its default subs, by Sample ID or by Lab Code", async () => {
      for (const by of ["sampleIdent", "labCode"] as const) {
        const sample = await barging();
        const title = await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } });
        const key = by === "labCode" ? title.labCode! : title.sampleIdent!;
        const rows = [1, 2, 3].map((n) => ({ code: `${n}`, ...results() }));
        const line = (row: { ni: number; fe: number; co: number }) => [key, row.ni, row.fe, row.co].join(",");
        // Keyed by Lab Code, the sheet heads that column so.
        const csv = [`${by === "labCode" ? "Kode Lab" : "Sample ID"},Ni,Fe,Co`, ...rows.map(line)].join("\n");

        // A fourth is not one of the three.
        const fourth = await sheet(`${csv}\n${line(results())}`, { key: by });
        expect(fourth.body.data.rows.at(-1)).toMatchObject({ status: "invalid", field: "sampleIdent" });

        const applied = await sheet(csv, { apply: true, key: by });
        expect(applied.body.data.summary, by).toMatchObject({ update: 3, create: 0, invalid: 0 });
        const subs = await subsOf(sample.id);
        for (const row of rows) expect(Number(subs.find((sub) => sub.subCode === row.code)!.ni)).toBe(row.ni);
        expect((await prisma.labRecord.findUniqueOrThrow({ where: { id: sample.id } })).ni).toBeNull();
      }
    });

    it("are not taken for another sample's sub called (1)", async () => {
      const plain = await barcode();
      expect((await identity(plain.code, { ...parts(plain, otherId), subs: ["1"] })).status).toBe(200);
      expect(await codesOf(plain.id)).toEqual(["1"]);
      // Not a title: its own results go on it, and a later save of its identity keeps the sub.
      expect((await save({ records: [{ id: plain.id, ...results() }] })).status).toBe(200);
      expect((await identity(plain.code, { ...parts(plain, otherId), sackCount: 9 })).status).toBe(200);
      expect(await codesOf(plain.id)).toEqual(["1"]);
    });

    it("leave a bracketed code of any other kind a sub-sample of its own", async () => {
      const bg = await barging();
      const plain = await barcode();
      expect((await identity(plain.code, parts(plain, null))).status).toBe(200);
      const [title, other] = await Promise.all(
        [bg, plain].map(({ id }) => prisma.labRecord.findUniqueOrThrow({ where: { id } }))
      );
      const keys = [`${title.sampleIdent} (200)`, `${title.sampleIdent} (-20)`, `${other.sampleIdent} (200)`, `${other.sampleIdent} (MC)`];
      const csv = ["Sample ID,Ni,Fe,Co", ...keys.map((key) => [key, ...Object.values(results())].join(","))].join("\n");
      const applied = await sheet(csv, { apply: true });
      expect(applied.body.data.summary).toMatchObject({ create: 4, invalid: 0 });
      expect(await codesOf(bg.id)).toEqual([...NINE, "-20", "200"].sort());
      expect(await codesOf(plain.id)).toEqual(["200", "MC"]);
    });

    it("are refused when two of its subs are alike, whatever was confirmed", async () => {
      const sample = await barging();
      const same = results();
      const refused = await save({
        records: [
          { id: sample.subs[0].id, ...same },
          { id: sample.subs[1].id, ...same },
        ],
        duplicates: true,
        overwrite: true,
      });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("duplicate-blocked");
      expect(refused.body.details.duplicates).toHaveLength(2);
      for (const sub of await subsOf(sample.id)) expect(sub.ni).toBeNull();

      // One column apart is enough.
      const fixed = await save({
        records: [
          { id: sample.subs[0].id, ...same },
          { id: sample.subs[1].id, ...same, co: 0.0102 },
        ],
      });
      expect(fixed.status).toBe(200);
    });

    it("are refused when like a stored sample's, by any way in", async () => {
      const same = results();
      const stored = await barcode({ ...same, sampleIdent: `MOL/${tag}/STORED` });
      const sample = await barging();
      const sub = sample.subs[0];

      const typed = await save({ records: [{ id: sub.id, ...same }], duplicates: true });
      expect(typed.body.code).toBe("duplicate-blocked");
      expect(typed.body.details.duplicates[0].samples).toEqual([`MOL/${tag}/STORED`]);

      const csv = `Sample ID,Ni,Fe,Co\n${sub.sampleIdent},${same.ni},${same.fe},${same.co}`;
      const preview = await sheet(csv);
      expect(preview.body.data.rows[0].duplicateOf).toEqual([`MOL/${tag}/STORED`]);
      expect(preview.body.data.summary.blocked).toBe(1);
      expect((await sheet(csv, { apply: true, duplicates: true })).body.code).toBe("duplicate-blocked");

      const dialog = await answer(
        await editRecord(json(`/api/lab-records/${sub.id}`, "PATCH", same), { params: Promise.resolve({ id: sub.id }) })
      );
      expect(dialog.body).toMatchObject({ code: "duplicate-blocked" });

      // Its own results go in there, its Sample ID left alone.
      const corrected = await answer(
        await editRecord(json(`/api/lab-records/${sub.id}`, "PATCH", results()), { params: Promise.resolve({ id: sub.id }) })
      );
      expect(corrected.status).toBe(200);
      expect(corrected.body.data.sampleIdent).toBe(sub.sampleIdent);

      // Any other sample is refused the same way now.
      const plain = await barcode();
      expect((await save({ records: [{ id: plain.id, ...same }] })).body.code).toBe("duplicate-blocked");
      expect((await save({ records: [{ id: plain.id, ...same }], duplicates: true })).body.code).toBe("duplicate-blocked");
      expect(stored.id).not.toBe(plain.id);
    });

    it("count the sample as done once every sub has one", async () => {
      const sample = await barging();
      const list = async (results: string) =>
        (
          await answer(
            await listRecords(
              new NextRequest(`http://localhost/api/lab-records?search=${sample.code}&counts=true&results=${results}`)
            )
          )
        ).body.data;

      const before = await list("missing");
      expect(before.records).toHaveLength(1);
      expect(before.counts).toEqual({ missing: 1, present: 0 });
      // Listed as they are filled in: 200, ORI, MC.
      expect(before.records[0].subs.map((sub: { subCode: string }) => sub.subCode)).toEqual(BARGING_SUB_CODES);

      const saved = await save({ records: sample.subs.map((sub) => ({ id: sub.id, ...results() })) });
      expect(saved.status).toBe(200);
      expect((await list("missing")).records).toHaveLength(0);
      const after = await list("present");
      expect(after.records).toHaveLength(1);
    });
  });
});
