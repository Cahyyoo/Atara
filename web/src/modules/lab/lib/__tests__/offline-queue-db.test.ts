import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * Work a preparator's phone did with no signal, or with the server down, and
 * sent later: the offline pack it works from, an identity saved with the Lab
 * Code the phone gave it and the time it was received, and a stage move dated
 * when it was made. Against the real database; skipped when there is none.
 *
 * Shift days in 2001 keep the lab-code numbers here apart from real ones.
 */

const session = {
  userId: "",
  name: "Preparator test",
  email: "",
  role: "PREPARATOR" as const,
  department: "LAB" as const,
  sessionId: "test",
  client: "MOBILE" as const,
};
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { GET: offline } = await import("@/app/api/(lab)/samples/offline/route");
const { PATCH: identity } = await import("@/app/api/(lab)/samples/[code]/identity/route");
const { POST: scan } = await import("@/app/api/(lab)/samples/scan/route");
const { loadOfflinePack } = await import("@/modules/lab/lib/samples/offline-pack");

function json(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

const saveIdentity = (code: string, body: unknown) =>
  identity(json(`/api/samples/${code}/identity`, "PATCH", body), { params: Promise.resolve({ code }) });

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[offline-queue] skipped: no database reachable");
}

describe.skipIf(!reachable)("work a phone sends after being offline", () => {
  const tag = `OQ${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { users: [] as string[], samples: [] as string[], options: [] as string[] };
  const stages: Record<string, string> = {};
  let placeId = "";

  async function makeSample(n: number, data: { stageKey?: string; ident?: string; deleted?: boolean } = {}) {
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${n}`,
        createdById: session.userId,
        currentStageId: data.stageKey ? stages[data.stageKey] : null,
        deletedAt: data.deleted ? new Date() : null,
        labRecord: {
          create: {
            shiftDate: new Date("2001-01-01T00:00:00Z"),
            sampleIdent: data.ident ?? null,
            labCode: data.ident ? `${tag}.${n}` : null,
          },
        },
      },
    });
    created.samples.push(sample.id);
    return sample;
  }

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}-pr@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" as const },
    });
    created.users.push(user.id);
    session.userId = user.id;
    for (const stage of await prisma.stage.findMany()) if (stage.key) stages[stage.key] = stage.id;
    const place = await prisma.masterOption.create({ data: { kind: "PLACE", code: tag } });
    created.options.push(place.id);
    placeId = place.id;
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({ where: { sampleId: { in: created.samples } }, select: { id: true } });
    const ids = records.map((record) => record.id);
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sampleLog.deleteMany({ where: { sampleId: { in: created.samples } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.masterOption.deleteMany({ where: { id: { in: created.options } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  });

  it("packs every live sample, and later only what changed", async () => {
    await makeSample(1);
    const finalized = await makeSample(2, { stageKey: "REPORT", ident: `${tag} A` });
    await makeSample(3, { deleted: true });

    const response = await offline(new NextRequest("http://localhost/api/samples/offline"));
    expect(response.status).toBe(200);
    const full = (await response.json()).data;
    const mine = full.samples.filter((sample: { sampleCode: string }) => sample.sampleCode.startsWith(tag));
    expect(mine.map((sample: { sampleCode: string }) => sample.sampleCode).sort()).toEqual([`${tag}-1`, `${tag}-2`]);
    expect(full.full).toBe(true);

    const since = new Date(full.generatedAt);
    await prisma.sample.update({ where: { id: finalized.id }, data: { currentStageId: stages.FINAL_REPORT } });
    const delta = await loadOfflinePack({ since, hide: false });
    expect(delta.full).toBe(false);
    expect(delta.removed).toContain(`${tag}-2`);
    expect(delta.samples.some((sample) => sample.sampleCode === `${tag}-1`)).toBe(false);
  });

  it("tells the phone the last lab-code number of recent shift days", async () => {
    await prisma.sample.create({
      data: {
        sampleCode: `${tag}-LC`,
        createdById: session.userId,
        labRecord: { create: { shiftDate: new Date("2001-01-05T00:00:00Z"), sequence: 7, labCode: `SPR.QLAB.20010105.007` } },
      },
    }).then((sample) => created.samples.push(sample.id));
    const pack = await loadOfflinePack({ hide: false, now: new Date("2001-01-06T03:00:00Z") });
    expect(pack.labCodeLast["20010105"]).toBe(7);
  });

  it("keeps the phone's lab code while free, and receives the sample when the phone did", async () => {
    await makeSample(4);
    const receivedAt = "2001-01-05T03:00:00.000Z";
    const response = await saveIdentity(`${tag}-4`, { placeId, labCode: "SPR.QLAB.20010105.009", receivedAt });
    expect(response.status).toBe(200);
    expect((await response.json()).data.labRecord.labCode).toBe("SPR.QLAB.20010105.009");

    const sample = await prisma.sample.findUniqueOrThrow({
      where: { sampleCode: `${tag}-4` },
      include: { logs: true, currentStage: true },
    });
    expect(sample.currentStage?.key).toBe("RECEIVED");
    expect(sample.logs[0].scannedAt.toISOString()).toBe(receivedAt);
  });

  it("gives the next free number of that day when the phone's is taken", async () => {
    await makeSample(5);
    const response = await saveIdentity(`${tag}-5`, {
      placeId,
      bargingNo: "2",
      labCode: "SPR.QLAB.20010105.009",
      receivedAt: "2001-01-05T04:00:00.000Z",
    });
    expect(response.status).toBe(200);
    expect((await response.json()).data.labRecord.labCode).toBe("SPR.QLAB.20010105.010");
  });

  it("numbers on the day it was received when the phone's code names another day", async () => {
    await makeSample(6);
    const response = await saveIdentity(`${tag}-6`, {
      placeId,
      bargingNo: "3",
      labCode: "SPR.QLAB.20010101.001",
      receivedAt: "2001-01-05T05:00:00.000Z",
    });
    expect((await response.json()).data.labRecord.labCode).toBe("SPR.QLAB.20010105.011");
  });

  it("dates a queued scan when it was made, never before the latest log or in the future", async () => {
    const received = await prisma.sampleLog.findFirstOrThrow({
      where: { sample: { sampleCode: `${tag}-4` } },
      orderBy: { scannedAt: "desc" },
    });

    const early = await scan(
      json("/api/samples/scan", "POST", {
        sample_code: `${tag}-4`,
        stage_id: stages.WET_PREP,
        scanned_at: "2001-01-05T01:00:00.000Z",
      })
    );
    expect(early.status).toBe(200);
    const wet = await prisma.sampleLog.findFirstOrThrow({
      where: { sample: { sampleCode: `${tag}-4` }, stageId: stages.WET_PREP },
    });
    expect(wet.scannedAt.getTime()).toBe(received.scannedAt.getTime() + 1000);

    const before = Date.now();
    const future = await scan(
      json("/api/samples/scan", "POST", {
        sample_code: `${tag}-4`,
        stage_id: stages.DRY_PREP,
        scanned_at: new Date(Date.now() + 3_600_000).toISOString(),
      })
    );
    expect(future.status).toBe(200);
    const dry = await prisma.sampleLog.findFirstOrThrow({
      where: { sample: { sampleCode: `${tag}-4` }, stageId: stages.DRY_PREP },
    });
    expect(dry.scannedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(dry.scannedAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
