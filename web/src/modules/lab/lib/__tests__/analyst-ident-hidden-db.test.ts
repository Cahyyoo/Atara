import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * An analyst works by Lab Code alone: the lab-record list, the history, the
 * Sample ID look-up and the import neither show a Sample ID nor match on one.
 * The database role, on the same routes, still sees it. Against the real
 * database; skipped when there is none.
 */

const session = {
  userId: "",
  name: "Analyst test",
  email: "",
  role: "ANALISIS" as "ANALISIS" | "DATABASE",
  department: "LAB" as const,
  sessionId: "test",
  client: "WEB" as const,
};
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { GET: listRecords } = await import("@/app/api/(lab)/lab-records/route");
const { GET: listHistory } = await import("@/app/api/(lab)/lab-records/history/route");
const { GET: recordHistory } = await import("@/app/api/(lab)/lab-records/[id]/history/route");
const { POST: resolveKeys } = await import("@/app/api/(lab)/lab-records/resolve/route");
const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");

function post(url: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[analyst-ident-hidden] skipped: no database reachable");
}

describe.skipIf(!reachable)("the Sample ID, withheld from an analyst", () => {
  const tag = `AIH${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { users: [] as string[], samples: [] as string[] };
  const labCode = `${tag}.LAB.001`;
  const ident = `MOL/${tag}/42/919.3`;
  let recordId = "";

  const list = async (search: string, role: "ANALISIS" | "DATABASE") => {
    session.role = role;
    const response = await listRecords(new NextRequest(`http://localhost/api/lab-records?search=${encodeURIComponent(search)}`));
    expect(response.status).toBe(200);
    return (await response.json()).data.records as Record<string, unknown>[];
  };

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Analyst`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" },
    });
    created.users.push(user.id);
    session.userId = user.id;
    const place = await prisma.masterOption.findFirst({ where: { kind: "PLACE" } });
    const stage = (await prisma.stage.findFirst({ where: { key: "DRY_PREP" } })) ?? (await prisma.stage.findFirstOrThrow());
    const sample = await prisma.sample.create({
      data: { sampleCode: `${tag}-1`, status: "IN_PROGRESS", createdById: user.id, currentStageId: stage.id },
    });
    created.samples.push(sample.id);
    const record = await prisma.labRecord.create({
      data: {
        sampleId: sample.id,
        labCode,
        shiftDate: new Date("2000-12-18T00:00:00Z"),
        sequence: (Date.now() % 100_000) * 100 + 1,
        sampleIdent: ident,
        placeId: place?.id ?? null,
        sequenceNo: "42",
      },
    });
    recordId = record.id;
    // One change to the identity alone, one to a result and the identity.
    await prisma.labRecordAudit.createMany({
      data: [
        { labRecordId: record.id, changedById: user.id, changes: { sampleIdent: { from: null, to: ident } } },
        {
          labRecordId: record.id,
          changedById: user.id,
          changes: { ni: { from: null, to: 1.5 }, sequenceNo: { from: "41", to: "42" } },
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: recordId } });
    await prisma.labRecordAudit.deleteMany({ where: { changedById: { in: created.users } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  });

  it("lists the record by Lab Code without its Sample ID or any part of it", async () => {
    const [record] = await list(labCode, "ANALISIS");
    expect(record).toMatchObject({
      labCode,
      sampleIdent: null,
      placeId: null,
      sequenceNo: null,
      hasSampleIdent: true,
      identHidden: true,
      isBlank: false,
    });
  });

  it("finds nothing by Sample ID for an analyst, and the record for the database role", async () => {
    expect(await list(ident, "ANALISIS")).toEqual([]);
    const [record] = await list(ident, "DATABASE");
    expect(record).toMatchObject({ labCode, sampleIdent: ident, sequenceNo: "42" });
  });

  it("keeps the identity out of the history, and drops a change that was only that", async () => {
    session.role = "ANALISIS";
    const one = await recordHistory(new NextRequest(`http://localhost/api/lab-records/${recordId}/history`), {
      params: Promise.resolve({ id: recordId }),
    });
    const entries = (await one.json()).data.entries as { changes: Record<string, unknown>; record: { sampleIdent: unknown } }[];
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0].changes)).toEqual(["ni"]);
    expect(entries[0].record.sampleIdent).toBeNull();

    const byIdent = await listHistory(
      new NextRequest(`http://localhost/api/lab-records/history?changes=all&search=${encodeURIComponent(ident)}`)
    );
    expect((await byIdent.json()).data.entries).toEqual([]);
    const byCode = await listHistory(new NextRequest(`http://localhost/api/lab-records/history?changes=all&search=${labCode}`));
    expect((await byCode.json()).data.entries).toHaveLength(1);
  });

  it("refuses the Sample ID look-up to an analyst", async () => {
    session.role = "ANALISIS";
    const response = await resolveKeys(post("/api/lab-records/resolve", { keys: [ident] }));
    expect(response.status).toBe(403);
  });

  it("matches an analyst's import by Lab Code only", async () => {
    session.role = "ANALISIS";
    const byIdent = await importSheet(post("/api/lab-records/import", { csv: `Sample ID,Ni\n${ident},1.6\n` }));
    expect(byIdent.status).toBe(422);
    expect((await byIdent.json()).code).toBe("import-noLabCode");

    // Both columns: the Lab Code is the one read, even with no key asked for.
    const both = await importSheet(post("/api/lab-records/import", { csv: `Sample ID,Kode Lab,Ni\nnothing,${labCode},1.6\n` }));
    expect(both.status).toBe(200);
    const [row] = (await both.json()).data.rows as { labCode: string; status: string }[];
    expect(row).toMatchObject({ labCode, status: "update" });
  });
});
