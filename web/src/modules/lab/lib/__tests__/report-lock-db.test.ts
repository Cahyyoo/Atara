import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * A sample in REPORT keeps its results (report-lock.ts): every way of writing
 * one is refused, for its sub-samples too. The rule never asks who is saving.
 * Against the real database (skipped when there is none).
 */

// Keyed by Sample ID, as for a role that is shown it: the analyst's own
// import is keyed by Lab Code (analyst-ident-hidden-db.test.ts).
const session = { userId: "", name: "Lock test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");
const { PATCH: editRecord } = await import("@/app/api/(lab)/lab-records/[id]/route");
const { DELETE: removeSubs } = await import("@/app/api/(lab)/lab-records/subs/route");

function json(method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest("http://localhost/api/x", {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
const save = async (body: unknown) => answer(await bulk(json("PATCH", body)));
const sheet = async (csv: string, apply = false) => answer(await importSheet(json("POST", { csv, apply, overwrite: true, duplicates: true })));
const edit = async (id: string, body: unknown) => answer(await editRecord(json("PATCH", body), { params: Promise.resolve({ id }) }));
const drop = async (ids: string[]) => answer(await removeSubs(json("DELETE", { ids })));

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[report-lock-db] skipped: no database reachable");

describe.skipIf(!reachable)("results of a sample in REPORT", () => {
  const tag = `RL${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const sampleIds: string[] = [];
  const recordIds: string[] = [];
  let stageIds: Record<string, string> = {};
  let seq = 0;

  /** A sample on REPORT with Ni 1.5, and one sub-sample (-20) with Ni 1.1. */
  async function reported() {
    seq += 1;
    const ident = `MOL/${tag}/${seq}`;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-S${seq}`,
        createdById: session.userId,
        currentStageId: stageIds.REPORT,
        status: "COMPLETED",
        labRecord: {
          create: {
            labCode: `${tag}.${seq}`,
            shiftDate: new Date("2000-12-18T00:00:00Z"),
            sequence: (Date.now() % 100_000) * 100 + seq,
            sampleIdent: ident,
            ni: 1.5,
          },
        },
      },
      include: { labRecord: true },
    });
    const record = sample.labRecord!;
    const sub = await prisma.labRecord.create({
      data: { labCode: `${tag}.${seq} (-20)`, shiftDate: record.shiftDate, parentId: record.id, subCode: "-20", sampleIdent: `${ident} (-20)`, ni: 1.1 },
    });
    sampleIds.push(sample.id);
    recordIds.push(record.id, sub.id);
    return { sample, record, sub, ident };
  }
  const ni = async (id: string) => Number((await prisma.labRecord.findUniqueOrThrow({ where: { id } })).ni);

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Analyst`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" },
    });
    session.userId = user.id;
    stageIds = Object.fromEntries((await prisma.stage.findMany()).map((stage) => [stage.key!, stage.id]));
  });

  afterAll(async () => {
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: recordIds } } });
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: recordIds } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("are not typed over, filled in or emptied on the entry screen", async () => {
    const { record, sub } = await reported();
    for (const values of [{ ni: 2 }, { fe: 20 }, { ni: null }, { xrayInstrument: "S2 PUMA" }]) {
      const { status, body } = await save({ records: [{ id: record.id, ...values }], overwrite: true });
      expect(status).toBe(409);
      expect(body.code).toBe("reported");
    }
    expect((await save({ records: [{ id: sub.id, ni: 2 }], overwrite: true })).body.code).toBe("reported");
    expect(await ni(record.id)).toBe(1.5);
    expect(await ni(sub.id)).toBe(1.1);
  });

  it("cancel the whole save, the other rows' results with it", async () => {
    const { record } = await reported();
    const open = await reported();
    await prisma.sample.update({ where: { id: open.sample.id }, data: { currentStageId: stageIds.ANALYSIS } });
    const { status } = await save({ records: [{ id: open.record.id, ni: 1.77 }, { id: record.id, ni: 1.88 }], overwrite: true });
    expect(status).toBe(409);
    expect(await ni(open.record.id)).toBe(1.5);
  });

  it("gain no new sub-sample with results", async () => {
    const { record } = await reported();
    expect((await save({ records: [{ parentId: record.id, subCode: "+60", ni: 2 }] })).body.code).toBe("reported");
    expect(await prisma.labRecord.count({ where: { parentId: record.id } })).toBe(1);
  });

  it("are locked rows on a pasted sheet, which saves nothing while they are on it", async () => {
    const { record, sub, ident } = await reported();
    const csv = `Sample ID\tNi\n${ident}\t2.5\n${ident} (-20)\t2.6\n${ident} (+60)\t2.7`;
    const { status, body } = await sheet(csv);
    expect(status).toBe(200);
    expect(body.data.rows.map((row: { status: string; locked?: boolean }) => [row.status, row.locked])).toEqual([
      ["invalid", true],
      ["invalid", true],
      ["invalid", true],
    ]);
    expect((await sheet(csv, true)).status).toBe(422);
    expect(await ni(record.id)).toBe(1.5);
    expect(await ni(sub.id)).toBe(1.1);

    // The same figures again change nothing, and are no fault.
    const same = await sheet(`Sample ID\tNi\n${ident}\t1.5`);
    expect(same.body.data.rows[0].status).toBe("unchanged");
  });

  it("are not edited in the Sample Database, where remarks still are", async () => {
    const { record } = await reported();
    expect((await edit(record.id, { ni: 2 })).body.code).toBe("reported");
    // The weighing is sent along and left alone: it is the preparator's, from the phone.
    expect((await edit(record.id, { ni: 1.5, remarks: `${tag} note`, wd: 1922 })).status).toBe(200);
    const now = await prisma.labRecord.findUniqueOrThrow({ where: { id: record.id } });
    expect(now.remarks).toBe(`${tag} note`);
    expect(now.wd).toBeNull();
    expect(Number(now.ni)).toBe(1.5);
    expect((await save({ records: [{ id: record.id, remarks: `${tag} again` }] })).status).toBe(200);
  });

  it("keep their sub-samples", async () => {
    const { sub } = await reported();
    expect((await drop([sub.id])).body.code).toBe("reported");
    expect(await ni(sub.id)).toBe(1.1);
  });

  it("open again once the sample is taken back to ANALISA", async () => {
    const { sample, record, sub } = await reported();
    await prisma.sample.update({ where: { id: sample.id }, data: { currentStageId: stageIds.ANALYSIS } });
    expect((await save({ records: [{ id: record.id, ni: 1.9 }, { id: sub.id, ni: 1.8 }], overwrite: true })).status).toBe(200);
    expect(await ni(record.id)).toBe(1.9);
    expect((await drop([sub.id])).status).toBe(200);
  });
});
