import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { formatShiftDate, getShiftDate } from "@/modules/lab/lib/stages/shift-date";
import { RESULTS_STAGE_KEY, RESULTS_STAGE_NOTE } from "@/modules/lab/lib/stages/stage-auto";

/**
 * The lab flow around a sample's Sample ID and results, against the real
 * database (skipped when there is none):
 *  - a barcode is made without a lab code; the code comes with the Sample ID,
 *    numbered in the day it is filled in, and stays once given;
 *  - saving results moves the sample to ANALISA, never back from REPORT;
 *  - the analyst takes samples on from ANALISA to REPORT, and from nowhere else;
 *  - typed results identical to a stored sample's are a warning the save has
 *    to have heard.
 */

const session = { userId: "", name: "Flow test", email: "", role: "PREPARATOR" as "PREPARATOR" | "ANALISIS", department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { PATCH: editIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");
const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { createSamplesWithLabCodes } = await import("@/modules/lab/lib/samples/sample-creation");
const { POST: report } = await import("@/app/api/(lab)/samples/report/route");
const { GET: listRecords } = await import("@/app/api/(lab)/lab-records/route");

function json(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

async function identity(code: string, body: unknown) {
  const response = await editIdentity(json(`/api/samples/${code}/identity`, "PATCH", body), {
    params: Promise.resolve({ code }),
  });
  return { status: response.status, body: await response.json() };
}

async function saveResults(body: unknown) {
  const response = await bulk(json("/api/lab-records/bulk", "PATCH", body));
  return { status: response.status, body: await response.json() };
}

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[lab-code-and-stage-db] skipped: no database reachable");
}

describe.skipIf(!reachable)("lab code, stage and duplicate results", () => {
  const tag = `LF${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { users: [] as string[], samples: [] as string[], option: "" };
  let placeId = "";
  let preparatorId = "";
  let analystId = "";
  let seq = 0;

  /** A sample with a Sample ID and a lab code, on the stage given. */
  async function identified(stageKey: string | null) {
    seq += 1;
    const stage = stageKey ? await prisma.stage.findFirst({ where: { key: stageKey } }) : null;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-S${seq}`,
        createdById: preparatorId,
        currentStageId: stage?.id ?? null,
        status: stage ? "IN_PROGRESS" : "PENDING",
        labRecord: {
          create: {
            labCode: `${tag}.${seq}`,
            shiftDate: new Date("2000-12-17T00:00:00Z"),
            sequence: (Date.now() % 100_000) * 100 + seq,
            sampleIdent: `MOL/${tag}/${seq}`,
          },
        },
      },
      include: { labRecord: true },
    });
    created.samples.push(sample.id);
    return sample;
  }

  beforeAll(async () => {
    const preparator = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}-pr@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" as const },
    });
    const analyst = await prisma.user.create({
      data: { name: `${tag} Analyst`, email: `${tag.toLowerCase()}-an@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" as const },
    });
    created.users.push(preparator.id, analyst.id);
    preparatorId = preparator.id;
    analystId = analyst.id;

    let place = await prisma.masterOption.findFirst({ where: { kind: "PLACE", code: "MOL" } });
    if (!place) {
      place = await prisma.masterOption.create({ data: { kind: "PLACE", code: "MOL" } });
      created.option = place.id;
    }
    placeId = place.id;
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({ where: { sampleId: { in: created.samples } }, select: { id: true } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: records.map((record) => record.id) } } });
    // Queued for Odoo along the way (when it is configured): not left for its own test to send.
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: records.map((record) => record.id) } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    if (created.option) await prisma.masterOption.delete({ where: { id: created.option } });
  });

  describe("the lab code comes with the Sample ID", () => {
    let codes: string[] = [];

    beforeAll(async () => {
      session.userId = preparatorId;
      session.role = "PREPARATOR";
      const made = await createSamplesWithLabCodes({ identities: [{}, {}], createdById: preparatorId });
      codes = made.map((sample) => sample.sampleCode);
      const rows = await prisma.sample.findMany({ where: { sampleCode: { in: codes } }, select: { id: true } });
      created.samples.push(...rows.map((row) => row.id));
    });

    it("makes a barcode without one", async () => {
      const records = await prisma.labRecord.findMany({ where: { sample: { sampleCode: { in: codes } } } });
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record.labCode).toBeNull();
        expect(record.sequence).toBeNull();
      }
    });

    it("gives one, numbered today, when the Sample ID is filled in -- and audits it", async () => {
      const { status, body } = await identity(codes[0], { placeId, bargingNo: `${tag}A`, sequenceNo: 1 });
      expect(status).toBe(200);
      const today = getShiftDate();
      expect(body.data.labRecord.labCode).toMatch(new RegExp(`^SPR\\.QLAB\\.${formatShiftDate(today)}\\.\\d{3,}$`));

      const record = await prisma.labRecord.findFirstOrThrow({ where: { sample: { sampleCode: codes[0] } } });
      expect(record.shiftDate.toISOString()).toBe(today.toISOString());
      expect(record.sequence).not.toBeNull();
      const audit = await prisma.labRecordAudit.findFirst({ where: { labRecordId: record.id, reason: "Lab code assigned" } });
      expect(audit?.changes).toMatchObject({ labCode: { from: null, to: record.labCode } });
    });

    it("keeps the code when the Sample ID changes or is cleared", async () => {
      const before = await prisma.labRecord.findFirstOrThrow({ where: { sample: { sampleCode: codes[0] } } });
      await identity(codes[0], { sequenceNo: 2 });
      await identity(codes[0], { placeId: null });
      const after = await prisma.labRecord.findFirstOrThrow({ where: { sample: { sampleCode: codes[0] } } });
      expect(after.sampleIdent).toBeNull();
      expect(after.labCode).toBe(before.labCode);
    });

    it("gives one to a sample whose place is not known, by its pit", async () => {
      const [made] = await createSamplesWithLabCodes({ identities: [{}], createdById: preparatorId });
      const row = await prisma.sample.findUniqueOrThrow({ where: { sampleCode: made.sampleCode } });
      created.samples.push(row.id);
      const pit = await prisma.masterOption.create({ data: { kind: "PIT", code: `${tag}P` } });
      try {
        const { status, body } = await identity(made.sampleCode, { pitId: pit.id, sequenceNo: "A12" });
        expect(status).toBe(200);
        expect(body.data.labRecord).toMatchObject({ placeId: null, sampleIdent: `${tag}P/A12` });
        expect(body.data.labRecord.labCode).toMatch(/^SPR\.QLAB\./);
      } finally {
        await prisma.labRecord.updateMany({ where: { pitId: pit.id }, data: { pitId: null } });
        await prisma.masterOption.delete({ where: { id: pit.id } });
      }
    });

    it("gives two samples identified at once two different codes", async () => {
      const second = await createSamplesWithLabCodes({ identities: [{}], createdById: preparatorId });
      const row = await prisma.sample.findUniqueOrThrow({ where: { sampleCode: second[0].sampleCode } });
      created.samples.push(row.id);

      const results = await Promise.all([
        identity(codes[1], { placeId, bargingNo: `${tag}B`, sequenceNo: 1 }),
        identity(second[0].sampleCode, { placeId, bargingNo: `${tag}C`, sequenceNo: 1 }),
      ]);
      expect(results.map((result) => result.status)).toEqual([200, 200]);
      const [a, b] = results.map((result) => result.body.data.labRecord.labCode as string);
      expect(a).toMatch(/^SPR\.QLAB\./);
      expect(b).toMatch(/^SPR\.QLAB\./);
      expect(a).not.toBe(b);
    });
  });

  describe("saving results", () => {
    beforeAll(() => {
      session.userId = analystId;
      session.role = "ANALISIS";
    });

    it("moves the sample to ANALISA and logs it under the analyst", async () => {
      const sample = await identified("DRY_PREP");
      const { status } = await saveResults({ records: [{ id: sample.labRecord!.id, ni: 1.2345, fe: 23.4567 }] });
      expect(status).toBe(200);

      const now = await prisma.sample.findUniqueOrThrow({ where: { id: sample.id }, include: { currentStage: true } });
      expect(now.currentStage?.key).toBe(RESULTS_STAGE_KEY);
      expect(now.status).toBe("IN_PROGRESS");
      const log = await prisma.sampleLog.findFirst({ where: { sampleId: sample.id } });
      expect(log).toMatchObject({ preparatorId: analystId, notes: RESULTS_STAGE_NOTE, isCorrection: false });
    });

    it("refuses results for a sample already in REPORT, and leaves it there", async () => {
      const sample = await identified("REPORT");
      const { status } = await saveResults({ records: [{ id: sample.labRecord!.id, ni: 1.3456, fe: 24.5678 }] });
      expect(status).toBe(409);
      const now = await prisma.sample.findUniqueOrThrow({ where: { id: sample.id }, include: { currentStage: true } });
      expect(now.currentStage?.key).toBe("REPORT");
      expect(await prisma.sampleLog.count({ where: { sampleId: sample.id } })).toBe(0);
    });

    it("does not move a sample whose save wrote no result", async () => {
      const sample = await identified("WET_PREP");
      const { status } = await saveResults({ records: [{ id: sample.labRecord!.id, remarks: `${tag} note` }] });
      expect(status).toBe(200);
      const now = await prisma.sample.findUniqueOrThrow({ where: { id: sample.id }, include: { currentStage: true } });
      expect(now.currentStage?.key).toBe("WET_PREP");
    });
  });

  describe("moving samples on to REPORT", () => {
    beforeAll(() => {
      session.userId = analystId;
      session.role = "ANALISIS";
    });

    const move = async (ids: string[]) => {
      const response = await report(json("/api/samples/report", "POST", { ids }), { params: Promise.resolve({}) });
      return { status: response.status, body: await response.json() };
    };
    const stageOf = async (id: string) => {
      const row = await prisma.sample.findUniqueOrThrow({ where: { id }, include: { currentStage: true } });
      return { key: row.currentStage?.key ?? null, status: row.status };
    };

    it("moves one sample, in progress (FINAL REPORT is the end) and logged under the analyst", async () => {
      const sample = await identified("ANALYSIS");
      const { status, body } = await move([sample.id]);
      expect(status).toBe(200);
      expect(body.data).toEqual({ moved: 1, skipped: 0 });
      expect(await stageOf(sample.id)).toEqual({ key: "REPORT", status: "IN_PROGRESS" });
      const log = await prisma.sampleLog.findFirst({ where: { sampleId: sample.id }, include: { stage: true } });
      expect(log).toMatchObject({ preparatorId: analystId, isCorrection: false, notes: null, stage: { key: "REPORT" } });
    });

    it("moves many, leaving those on another stage or deleted where they are", async () => {
      const [a, b, dry, done, gone] = [
        await identified("ANALYSIS"),
        await identified("ANALYSIS"),
        await identified("DRY_PREP"),
        await identified("REPORT"),
        await identified("ANALYSIS"),
      ];
      await prisma.sample.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

      const { body } = await move([a, b, dry, done, gone].map((sample) => sample.id));
      expect(body.data).toEqual({ moved: 2, skipped: 3 });
      expect((await stageOf(a.id)).key).toBe("REPORT");
      expect((await stageOf(b.id)).key).toBe("REPORT");
      expect((await stageOf(dry.id)).key).toBe("DRY_PREP");
      expect((await stageOf(gone.id)).key).toBe("ANALYSIS");
      expect(await prisma.sampleLog.count({ where: { sampleId: { in: [dry.id, done.id, gone.id] } } })).toBe(0);
    });

    it("refuses an empty list, and more than 200", async () => {
      expect((await move([])).status).toBe(422);
      expect((await move(Array.from({ length: 201 }, (_, n) => `${tag}-${n}`))).status).toBe(422);
    });
  });

  describe("results identical to another's", () => {
    beforeAll(() => {
      session.userId = analystId;
      session.role = "ANALISIS";
    });

    // Values no other sample in the database is likely to hold.
    // Ni 0.808 on purpose: Prisma sent that number to MySQL as 0.8080000000000001,
    // so a stored sample holding it was never found.
    const values = { ni: 0.808, fe: 31.24681, co: 0.13579, sio2: 41.97531, mgo: 5.12345, cao: 0.11223, al2o3: 9.87654 };

    it("refuses a row like a sample already stored, naming it, whatever the request says", async () => {
      const stored = await identified("DRY_PREP");
      expect((await saveResults({ records: [{ id: stored.labRecord!.id, ...values, cr: 0.5 }] })).status).toBe(200);

      // The whole row compared: Cr alone differing is another result, not a duplicate.
      const near = await identified("DRY_PREP");
      expect((await saveResults({ records: [{ id: near.labRecord!.id, ...values, cr: 0.7 }] })).status).toBe(200);

      const fresh = await identified("DRY_PREP");
      const refused = await saveResults({ records: [{ id: fresh.labRecord!.id, ...values, cr: 0.5 }] });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("duplicate-blocked");
      expect(refused.body.details.duplicates).toEqual([
        // Named by Lab Code: the analyst is not shown the Sample ID.
        { id: fresh.labRecord!.id, samples: [stored.labRecord!.labCode] },
      ]);
      const untouched = await prisma.labRecord.findUniqueOrThrow({ where: { id: fresh.labRecord!.id } });
      expect(untouched.ni).toBeNull();

      // The old confirmation is no way past it now.
      const confirmed = await saveResults({ records: [{ id: fresh.labRecord!.id, ...values, cr: 0.5 }], duplicates: true });
      expect(confirmed.body.code).toBe("duplicate-blocked");
      expect((await prisma.labRecord.findUniqueOrThrow({ where: { id: fresh.labRecord!.id } })).ni).toBeNull();

      // One result alike is nothing: a first Ni can match another sample's.
      const single = await saveResults({ records: [{ id: fresh.labRecord!.id, ni: values.ni }] });
      expect(single.status).toBe(200);
    });

    it("warns about two rows of one save alike among themselves", async () => {
      const [a, b] = [await identified("DRY_PREP"), await identified("DRY_PREP")];
      const alike = { ni: 1.86421, fe: 30.13579, co: 0.24681, sio2: 40.8642, mgo: 6.13579, cao: 0.22468, al2o3: 8.76543 };
      const refused = await saveResults({
        records: [
          { id: a.labRecord!.id, ...alike },
          { id: b.labRecord!.id, ...alike },
        ],
      });
      expect(refused.status).toBe(409);
      expect(refused.body.details.duplicates).toEqual(
        expect.arrayContaining([
          { id: a.labRecord!.id, lines: [b.labRecord!.id] },
          { id: b.labRecord!.id, lines: [a.labRecord!.id] },
        ])
      );
    });
  });
  describe("the Enter Results list", () => {
    it("holds only samples taken to dry prep or further, and counts only those", async () => {
      const rows = {
        none: await identified(null),
        wet: await identified("WET_PREP"),
        dry: await identified("DRY_PREP"),
        analysis: await identified("ANALYSIS"),
      };
      const list = async (ready: boolean) => {
        const url = `http://localhost/api/lab-records?search=${tag}.&pageSize=200&counts=true${ready ? "&ready=true" : ""}`;
        const body = await (await listRecords(new NextRequest(url))).json();
        return body.data as { records: { id: string }[]; counts: { missing: number; present: number } };
      };
      const ids = (records: { id: string }[]) => new Set(records.map((record) => record.id));

      const ready = await list(true);
      expect(ids(ready.records).has(rows.dry.labRecord!.id)).toBe(true);
      expect(ids(ready.records).has(rows.analysis.labRecord!.id)).toBe(true);
      expect(ids(ready.records).has(rows.wet.labRecord!.id)).toBe(false);
      expect(ids(ready.records).has(rows.none.labRecord!.id)).toBe(false);
      expect(ready.counts.missing + ready.counts.present).toBe(ready.records.length);

      // The Sample Database lists every stage.
      const all = await list(false);
      for (const sample of Object.values(rows)) expect(ids(all.records).has(sample.labRecord!.id)).toBe(true);
    });
  });
});
