import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { LAB_CAPABILITIES } from "@/modules/lab/capabilities";

/**
 * The moisture-content weighing from the preparator's phone: read and saved
 * by barcode, from wet preparation on, and locked in FINAL REPORT. Against the
 * real database (skipped when there is none).
 */

const session = { userId: "", name: "Weights test", email: "", role: "PREPARATOR" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { GET: readWeights, PATCH: saveWeights } = await import("@/app/api/(lab)/samples/[code]/weights/route");

const byCode = (code: string) => ({ params: Promise.resolve({ code }) });
async function read(code: string) {
  const response = await readWeights(new NextRequest(`http://localhost/api/samples/${code}/weights`), byCode(code));
  return { status: response.status, body: await response.json() };
}
async function save(code: string, body: unknown) {
  const text = JSON.stringify(body);
  const request = new NextRequest(`http://localhost/api/samples/${code}/weights`, {
    method: "PATCH",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
  const response = await saveWeights(request, byCode(code));
  return { status: response.status, body: await response.json() };
}

it("is the preparator's alone: the Database role only reads it", () => {
  expect(LAB_CAPABILITIES.editMoisture).toEqual(["PREPARATOR"]);
});

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[sample-weights-db] skipped: no database reachable");

describe.skipIf(!reachable)("the weighing from the phone", () => {
  const tag = `WG${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const sampleIds: string[] = [];
  let stageIds: Record<string, string> = {};
  let seq = 0;

  /** A barcode on a stage with its lab code, its record weighed with nothing yet. */
  async function onStage(key: string) {
    seq += 1;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${seq}`,
        createdById: session.userId,
        currentStageId: stageIds[key],
        status: key === "FINAL_REPORT" ? "COMPLETED" : "IN_PROGRESS",
        // With a lab code, which is what Odoo keys a record by: only those are queued.
        labRecord: { create: { shiftDate: new Date("2000-12-19T00:00:00Z"), labCode: `${tag}.${seq}` } },
      },
      include: { labRecord: true },
    });
    sampleIds.push(sample.id);
    return { code: sample.sampleCode, recordId: sample.labRecord!.id };
  }
  const stored = async (id: string) => {
    const record = await prisma.labRecord.findUniqueOrThrow({ where: { id } });
    return [record.wp, record.w0, record.wd].map((value) => (value === null ? null : Number(value)));
  };

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" },
    });
    session.userId = user.id;
    stageIds = Object.fromEntries((await prisma.stage.findMany()).map((stage) => [stage.key!, stage.id]));
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({ where: { sampleId: { in: sampleIds } }, select: { id: true } });
    const ids = records.map((record) => record.id);
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("saves Wp, W0 and Wd, audited and queued for Odoo", async () => {
    const { code, recordId } = await onStage("WET_PREP");
    expect((await read(code)).body.data).toEqual({ sampleCode: code, wp: null, w0: null, wd: null, locked: false, ready: true });

    const saved = await save(code, { wp: 564.5, w0: 3131.5, wd: 2276 });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ wp: 564.5, w0: 3131.5, wd: 2276 });
    expect(await stored(recordId)).toEqual([564.5, 3131.5, 2276]);
    const audit = await prisma.labRecordAudit.findFirst({ where: { labRecordId: recordId } });
    expect(audit).toMatchObject({ changedById: session.userId, changes: { wd: { from: null, to: 2276 } } });
    expect(await prisma.odooSyncQueue.count({ where: { labRecordId: recordId } })).toBe(1);
  });

  it("keeps a weight left out, so Wp and W0 can go first", async () => {
    const { code, recordId } = await onStage("DRY_PREP");
    expect((await save(code, { wp: 579, w0: 2810 })).status).toBe(200);
    expect((await save(code, { wd: 1922 })).status).toBe(200);
    expect(await stored(recordId)).toEqual([579, 2810, 1922]);
  });

  it("refuses a sample that has not reached wet preparation", async () => {
    const { code, recordId } = await onStage("RECEIVED");
    expect((await read(code)).body.data.ready).toBe(false);
    expect((await save(code, { wp: 579 })).status).toBe(409);
    expect(await stored(recordId)).toEqual([null, null, null]);
  });

  it("refuses a weighing that cannot be", async () => {
    const { code, recordId } = await onStage("WET_PREP");
    expect((await save(code, { wp: 579, w0: 2810, wd: 2900 })).status).toBe(422);
    expect(await stored(recordId)).toEqual([null, null, null]);
  });

  it("is locked in FINAL REPORT", async () => {
    const { code, recordId } = await onStage("FINAL_REPORT");
    expect((await read(code)).body.data.locked).toBe(true);
    const refused = await save(code, { wp: 579, w0: 2810, wd: 1922 });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("finalized");
    expect(await stored(recordId)).toEqual([null, null, null]);
  });

  it("answers 404 for a barcode that does not exist", async () => {
    expect((await read(`${tag}-NONE`)).status).toBe(404);
  });
});
