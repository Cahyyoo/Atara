import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { RECEIVED_STAGE_NOTE } from "@/modules/lab/lib/stages/stage-auto";

/**
 * The preparator filling in a sample's identity on the phone receives it: a
 * sample on no stage yet is put on DITERIMA with its Sample ID, and one already
 * on a stage stays there. Against the real database (skipped when there is none).
 */

const session = { userId: "", name: "Receive test", email: "", role: "PREPARATOR" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { PATCH: editIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");

const identity = async (code: string, body: unknown) => {
  const text = JSON.stringify(body);
  const request = new NextRequest(`http://localhost/api/samples/${code}/identity`, {
    method: "PATCH",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
  const response = await editIdentity(request, { params: Promise.resolve({ code }) });
  return { status: response.status, body: await response.json() };
};

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[identity-receives-db] skipped: no database reachable");

describe.skipIf(!reachable)("saving a sample's identity on the phone", () => {
  const tag = `RC${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const sampleIds: string[] = [];
  let placeId = "";
  let stageIds: Record<string, string> = {};
  let seq = 0;

  /** A barcode with no identity, on no stage unless one is given. */
  async function barcode(stage?: string) {
    seq += 1;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${seq}`,
        createdById: session.userId,
        ...(stage ? { currentStageId: stageIds[stage], status: "IN_PROGRESS" as const } : {}),
        labRecord: { create: { shiftDate: new Date("2000-12-16T00:00:00Z") } },
      },
    });
    sampleIds.push(sample.id);
    return sample;
  }
  const parts = () => ({ placeId, bargingNo: tag, sequenceNo: String(seq) });
  const stageOf = async (id: string) => {
    const row = await prisma.sample.findUniqueOrThrow({ where: { id }, include: { currentStage: true } });
    return { key: row.currentStage?.key ?? null, status: row.status, entered: row.stageEnteredAt !== null };
  };
  const logsOf = (sampleId: string) => prisma.sampleLog.findMany({ where: { sampleId }, include: { stage: true } });

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" },
    });
    session.userId = user.id;
    stageIds = Object.fromEntries((await prisma.stage.findMany()).map((stage) => [stage.key!, stage.id]));
    const place = await prisma.masterOption.findFirstOrThrow({ where: { kind: "PLACE", isActive: true } });
    placeId = place.id;
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({ where: { sampleId: { in: sampleIds } }, select: { id: true } });
    const ids = records.map((record) => record.id);
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sampleLog.deleteMany({ where: { sampleId: { in: sampleIds } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("receives a sample on no stage yet, logged under the preparator", async () => {
    const sample = await barcode();
    const { status } = await identity(sample.sampleCode, parts());
    expect(status).toBe(200);
    expect(await stageOf(sample.id)).toEqual({ key: "RECEIVED", status: "IN_PROGRESS", entered: true });
    const logs = await logsOf(sample.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ preparatorId: session.userId, isCorrection: false, notes: RECEIVED_STAGE_NOTE, stage: { key: "RECEIVED" } });
  });

  it("moves nothing on a check while the form is filled in", async () => {
    const sample = await barcode();
    expect((await identity(sample.sampleCode, { ...parts(), dryRun: true })).status).toBe(200);
    expect((await stageOf(sample.id)).key).toBeNull();
  });

  it("moves nothing while the identity gives no Sample ID", async () => {
    const sample = await barcode();
    expect((await identity(sample.sampleCode, { sackCount: 5 })).status).toBe(200);
    expect((await stageOf(sample.id)).key).toBeNull();
    expect(await logsOf(sample.id)).toHaveLength(0);
  });

  it("leaves a sample already on a stage where it is", async () => {
    const sample = await barcode("WET_PREP");
    expect((await identity(sample.sampleCode, parts())).status).toBe(200);
    expect((await stageOf(sample.id)).key).toBe("WET_PREP");
    expect(await logsOf(sample.id)).toHaveLength(0);
  });

  it("receives one still waiting when its complete identity is saved again unchanged", async () => {
    const sample = await barcode();
    const body = parts();
    await identity(sample.sampleCode, body);
    // Put back on no stage, the way a sample identified on the website waits.
    await prisma.sampleLog.deleteMany({ where: { sampleId: sample.id } });
    await prisma.sample.update({ where: { id: sample.id }, data: { currentStageId: null, status: "PENDING", stageEnteredAt: null } });

    const again = await identity(sample.sampleCode, body);
    expect(again.status).toBe(200);
    expect((await stageOf(sample.id)).key).toBe("RECEIVED");
    expect(await logsOf(sample.id)).toHaveLength(1);
  });
});
