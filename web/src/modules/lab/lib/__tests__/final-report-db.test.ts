import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * FINAL REPORT: the Database team moves a sample there from REPORT, where it
 * counts as completed and nothing about it changes any more (report-lock.ts),
 * until the lab admin's stage correction takes it back. Against the real
 * database (skipped when there is none).
 */

const session = { userId: "", name: "Final test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { POST: finalize } = await import("@/app/api/(lab)/samples/final-report/route");
const { POST: correct } = await import("@/app/api/(lab)/samples/[code]/stage/route");
const { PATCH: editRecord } = await import("@/app/api/(lab)/lab-records/[id]/route");
const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { PATCH: bulkIdentity } = await import("@/app/api/(lab)/lab-records/identity/route");
const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");
const { POST: weights } = await import("@/app/api/(lab)/lab-records/weights/route");
const { DELETE: removeSubs } = await import("@/app/api/(lab)/lab-records/subs/route");
const { PATCH: sampleIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");
const { POST: removeSamples } = await import("@/app/api/(lab)/samples/delete/route");

function json(method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest("http://localhost/api/x", {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
const none = { params: Promise.resolve({}) };
const byCode = (code: string) => ({ params: Promise.resolve({ code }) });

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[final-report-db] skipped: no database reachable");

describe.skipIf(!reachable)("FINAL REPORT", () => {
  const tag = `FR${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const sampleIds: string[] = [];
  const recordIds: string[] = [];
  let stageIds: Record<string, string> = {};
  let seq = 0;

  /** A sample on a stage, with Ni 1.5 and one sub-sample (-20). */
  async function onStage(key: string) {
    seq += 1;
    const ident = `MOL/${tag}/${seq}`;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-S${seq}`,
        createdById: session.userId,
        currentStageId: stageIds[key],
        status: key === "FINAL_REPORT" ? "COMPLETED" : "IN_PROGRESS",
        labRecord: {
          create: {
            labCode: `${tag}.${seq}`,
            shiftDate: new Date("2000-12-18T00:00:00Z"),
            sequence: (Date.now() % 100_000) * 100 + seq,
            sampleIdent: ident,
            ni: 1.5,
            remarks: "before",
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
  const stageOf = async (id: string) => {
    const row = await prisma.sample.findUniqueOrThrow({ where: { id }, include: { currentStage: true } });
    return { key: row.currentStage?.key ?? null, status: row.status, deleted: row.deletedAt !== null };
  };
  const remarksOf = async (id: string) => (await prisma.labRecord.findUniqueOrThrow({ where: { id } })).remarks;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Database`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "DATABASE", department: "LAB" },
    });
    session.userId = user.id;
    stageIds = Object.fromEntries((await prisma.stage.findMany()).map((stage) => [stage.key!, stage.id]));
  });

  afterAll(async () => {
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: recordIds } } });
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: recordIds } } });
    await prisma.sampleLog.deleteMany({ where: { sampleId: { in: sampleIds } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("is the last stage, after REPORT", () => {
    expect(stageIds.FINAL_REPORT).toBeTruthy();
  });

  it("takes samples from REPORT only, completed and logged under the Database user", async () => {
    const [report, analysis, gone] = [await onStage("REPORT"), await onStage("ANALYSIS"), await onStage("REPORT")];
    await prisma.sample.update({ where: { id: gone.sample.id }, data: { deletedAt: new Date() } });

    const { status, body } = await answer(
      await finalize(json("POST", { ids: [report.sample.id, analysis.sample.id, gone.sample.id] }), none)
    );
    expect(status).toBe(200);
    expect(body.data).toEqual({ moved: 1, skipped: 2 });
    expect(await stageOf(report.sample.id)).toEqual({ key: "FINAL_REPORT", status: "COMPLETED", deleted: false });
    expect((await stageOf(analysis.sample.id)).key).toBe("ANALYSIS");
    expect((await stageOf(gone.sample.id)).key).toBe("REPORT");
    const log = await prisma.sampleLog.findFirst({ where: { sampleId: report.sample.id }, include: { stage: true } });
    expect(log).toMatchObject({ preparatorId: session.userId, isCorrection: false, stage: { key: "FINAL_REPORT" } });
  });

  it("refuses every change to the sample, its identity, remarks, weighing and sub-samples", async () => {
    const { sample, record, sub, ident } = await onStage("FINAL_REPORT");

    const refusals = [
      await answer(await editRecord(json("PATCH", { remarks: "after" }), { params: Promise.resolve({ id: record.id }) })),
      await answer(await bulk(json("PATCH", { records: [{ id: record.id, remarks: "after" }] }))),
      await answer(await bulk(json("PATCH", { records: [{ parentId: record.id, subCode: "+60", ni: 2 }] }))),
      await answer(await bulkIdentity(json("PATCH", { groups: [{ ids: [record.id], set: { sackCount: 9 } }] }))),
      await answer(await sampleIdentity(json("PATCH", { sackCount: 9 }), byCode(sample.sampleCode))),
      await answer(await removeSubs(json("DELETE", { ids: [sub.id] }))),
      await answer(await removeSamples(json("POST", { ids: [sample.id] }))),
    ];
    for (const { status, body } of refusals) {
      expect(status).toBe(409);
      expect(body.code).toBe("finalized");
    }

    // A pasted sheet and a weighing paste mark its rows instead.
    const sheet = await answer(await importSheet(json("POST", { csv: `Sample ID\tNi\n${ident}\t2.5`, apply: false })));
    expect(sheet.body.data.rows[0]).toMatchObject({ status: "invalid", locked: true });
    const weighed = await answer(await weights(json("POST", { rows: [{ line: 1, key: ident, wp: 579, w0: 2810, wd: 1922 }] })));
    expect(weighed.body.data.rows[0].status).toBe("invalid");
    expect(weighed.body.data.saved).toBe(0);

    const now = await prisma.labRecord.findUniqueOrThrow({ where: { id: record.id } });
    expect(now.remarks).toBe("before");
    expect(now.sackCount).toBeNull();
    expect(now.wd).toBeNull();
    expect(await prisma.labRecord.count({ where: { parentId: record.id } })).toBe(1);
    expect((await stageOf(sample.id)).deleted).toBe(false);
  });

  it("leaves a sample in REPORT open to everything but its results", async () => {
    const { record } = await onStage("REPORT");
    expect((await answer(await editRecord(json("PATCH", { remarks: "after" }), { params: Promise.resolve({ id: record.id }) }))).status).toBe(200);
    expect(await remarksOf(record.id)).toBe("after");
    const results = await answer(await bulk(json("PATCH", { records: [{ id: record.id, ni: 2 }], overwrite: true })));
    expect(results.body.code).toBe("reported");
  });

  it("is never reached by a stage correction, only left by one", async () => {
    const { sample, record } = await onStage("REPORT");
    const into = await answer(await correct(json("POST", { stageId: stageIds.FINAL_REPORT, reason: "trying the way in" }), byCode(sample.sampleCode)));
    expect(into.status).toBe(403);
    expect((await stageOf(sample.id)).key).toBe("REPORT");

    await finalize(json("POST", { ids: [sample.id] }), none);
    const out = await answer(await correct(json("POST", { stageId: stageIds.REPORT, reason: "opened again for a fix" }), byCode(sample.sampleCode)));
    expect(out.status).toBe(200);
    expect(await stageOf(sample.id)).toMatchObject({ key: "REPORT", status: "IN_PROGRESS" });
    expect((await answer(await editRecord(json("PATCH", { remarks: "fixed" }), { params: Promise.resolve({ id: record.id }) }))).status).toBe(200);
    expect(await remarksOf(record.id)).toBe("fixed");
  });
});
