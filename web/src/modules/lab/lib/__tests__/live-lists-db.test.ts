import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * The lists are answered from memory until the data changes, and from the
 * database at the very next request after it does (lab-data.ts) -- a scan from
 * the phone, results saved, a sample removed. Against the real database
 * (skipped when there is none).
 */

const session = {
  userId: "",
  name: "Live test",
  email: "",
  role: "DATABASE" as "DATABASE" | "PREPARATOR" | "ANALISIS",
  department: "LAB" as const,
  sessionId: "test",
  client: "WEB" as "WEB" | "MOBILE",
};
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));
/** The lab admin's switch, set here rather than in the database everybody shares. */
const settings = vi.hoisted(() => ({ mobileShowSampleIdent: true }));
vi.mock("@/modules/lab/lib/settings/lab-settings", () => ({ getLabSettings: async () => settings }));

const { GET: listRecords } = await import("@/app/api/(lab)/lab-records/route");
const { GET: listSamples } = await import("@/app/api/(lab)/samples/route");
const { GET: labChanges } = await import("@/app/api/(lab)/lab-changes/route");
const { POST: scan } = await import("@/app/api/(lab)/samples/scan/route");
const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { POST: remove } = await import("@/app/api/(lab)/samples/delete/route");

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[live-lists-db] skipped: no database reachable");

function json(method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest("http://localhost/api/x", {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}
const version = async () => (await (await labChanges(new NextRequest("http://localhost/api/lab-changes"))).json()).data.version as string;

describe.skipIf(!reachable)("lists that follow the data", () => {
  const tag = `LV${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const userIds: string[] = [];
  const sampleIds: string[] = [];
  let stageIds: Record<string, string> = {};
  let seq = 0;

  async function sample(stage: string) {
    seq += 1;
    const made = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-S${seq}`,
        createdById: userIds[0],
        currentStageId: stageIds[stage],
        status: "IN_PROGRESS",
        labRecord: {
          create: {
            labCode: `${tag}.${seq}`,
            shiftDate: new Date("2000-12-19T00:00:00Z"),
            sequence: (Date.now() % 100_000) * 100 + seq,
            sampleIdent: `MOL/${tag}/${seq}`,
          },
        },
      },
      include: { labRecord: true },
    });
    sampleIds.push(made.id);
    return made;
  }
  const records = async (code: string) =>
    (await (await listRecords(new NextRequest(`http://localhost/api/lab-records?search=${code}`))).json()).data.records as {
      ni: number | null;
      sample: { currentStage: { key: string } | null };
    }[];
  const samples = async (code: string) =>
    (await (await listSamples(new NextRequest(`http://localhost/api/samples?search=${code}`))).json()).data.samples as {
      sampleIdent: string | null;
      currentStage: { key: string } | null;
    }[];

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} User`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" },
    });
    userIds.push(user.id);
    session.userId = user.id;
    stageIds = Object.fromEntries((await prisma.stage.findMany()).map((stage) => [stage.key!, stage.id]));
  });

  afterAll(async () => {
    const own = await prisma.labRecord.findMany({ where: { sampleId: { in: sampleIds } }, select: { id: true } });
    const ids = own.map((record) => record.id);
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("answers the second request from memory", async () => {
    const { sampleCode } = await sample("RECEIVED");
    await records(sampleCode);
    await samples(sampleCode);
    const find = [vi.spyOn(prisma.labRecord, "findMany"), vi.spyOn(prisma.sample, "findMany"), vi.spyOn(prisma.sample, "count")];
    expect(await records(sampleCode)).toHaveLength(1);
    expect(await samples(sampleCode)).toHaveLength(1);
    for (const spy of find) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("shows a scan from the phone at the very next request", async () => {
    const { sampleCode } = await sample("RECEIVED");
    expect((await records(sampleCode))[0].sample.currentStage?.key).toBe("RECEIVED");
    expect((await samples(sampleCode))[0].currentStage?.key).toBe("RECEIVED");
    const before = await version();

    session.role = "PREPARATOR";
    const response = await scan(json("POST", { sample_code: sampleCode, stage_id: stageIds.WET_PREP }));
    expect(response.status).toBe(200);
    session.role = "DATABASE";

    expect(await version()).not.toBe(before);
    expect((await records(sampleCode))[0].sample.currentStage?.key).toBe("WET_PREP");
    expect((await samples(sampleCode))[0].currentStage?.key).toBe("WET_PREP");
  });

  it("shows results saved, and the sample moved by them", async () => {
    const made = await sample("DRY_PREP");
    expect((await records(made.sampleCode))[0].ni).toBeNull();
    const before = await version();
    session.role = "ANALISIS";
    expect((await bulk(json("PATCH", { records: [{ id: made.labRecord!.id, ni: 1.2346, fe: 23.4561 }] }))).status).toBe(200);
    session.role = "DATABASE";
    expect(await version()).not.toBe(before);
    expect(await records(made.sampleCode)).toMatchObject([{ ni: 1.2346, sample: { currentStage: { key: "ANALYSIS" } } }]);
  });

  it("leaves out a sample removed", async () => {
    const made = await sample("RECEIVED");
    expect(await records(made.sampleCode)).toHaveLength(1);
    expect((await remove(json("POST", { ids: [made.id] }))).status).toBe(200);
    expect(await records(made.sampleCode)).toHaveLength(0);
    expect(await samples(made.sampleCode)).toHaveLength(0);
  });

  it("still keeps Sample IDs from a phone when they are hidden, whoever asked first", async () => {
    const made = await sample("RECEIVED");
    settings.mobileShowSampleIdent = false;
    try {
      expect((await samples(made.sampleCode))[0].sampleIdent).toBe(made.labRecord!.sampleIdent);
      session.client = "MOBILE";
      expect((await samples(made.sampleCode))[0].sampleIdent).toBeNull();
      session.client = "WEB";
      expect((await samples(made.sampleCode))[0].sampleIdent).toBe(made.labRecord!.sampleIdent);
    } finally {
      session.client = "WEB";
      settings.mobileShowSampleIdent = true;
    }
  });
});
