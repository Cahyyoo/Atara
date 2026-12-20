import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * A result below the detection limit ("<0.01") saved with its "<", a BLANK
 * whose Ni is over 0.5 refused on every way in, and the phone's MC box --
 * against the real database (skipped when there is none).
 */

// Keyed by Sample ID, as for a role that is shown it: the analyst's own
// import is keyed by Lab Code (analyst-ident-hidden-db.test.ts).
const session = { userId: "", name: "Below test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { PATCH: edit } = await import("@/app/api/(lab)/lab-records/[id]/route");
const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");
const { PATCH: saveIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");

function request(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}
async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}
const saveRows = async (records: unknown[]) =>
  answer(await bulk(request("/api/lab-records/bulk", "PATCH", { records, overwrite: true })));
const paste = async (csv: string, apply = true) =>
  answer(await importSheet(request("/api/lab-records/import", "POST", { csv, apply, overwrite: true })));

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) console.warn("[below-limit-db] skipped: no database reachable");

describe.skipIf(!reachable)("below the limit, BLANK's Ni and the MC box", () => {
  const tag = `BL${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const sampleIds: string[] = [];
  let seq = 0;

  /** A sample with a Sample ID; a BLANK one when asked. */
  async function aSample(blank = false) {
    seq += 1;
    const ident = blank ? `MOL/${tag}/BLANK/${seq}` : `MOL/${tag}/TP/${seq}`;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${seq}`,
        createdById: session.userId,
        labRecord: {
          create: {
            labCode: `${tag}.${seq}`,
            shiftDate: new Date("2000-12-19T00:00:00Z"),
            sequence: (Date.now() % 100_000) * 100 + seq,
            sampleIdent: ident,
          },
        },
      },
      include: { labRecord: true },
    });
    sampleIds.push(sample.id);
    return { code: sample.sampleCode, id: sample.labRecord!.id, ident };
  }
  const stored = (id: string) => prisma.labRecord.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Analyst`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" },
    });
    session.userId = user.id;
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({
      where: { OR: [{ sampleId: { in: sampleIds } }, { parent: { sampleId: { in: sampleIds } } }] },
      select: { id: true },
    });
    const ids = records.map((record) => record.id);
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sampleLog.deleteMany({ where: { sampleId: { in: sampleIds } } });
    await prisma.sample.deleteMany({ where: { id: { in: sampleIds } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("saves <0.01 from the grid as 0.01 with its <, audited as <0.01", async () => {
    const { id } = await aSample();
    expect((await saveRows([{ id, ni: "<0.01", fe: 12.5 }])).status).toBe(200);
    const record = await stored(id);
    expect([Number(record.ni), Number(record.fe), record.belowLimit]).toEqual([0.01, 12.5, ["ni"]]);
    const audit = await prisma.labRecordAudit.findFirst({ where: { labRecordId: id } });
    expect(audit?.changes).toMatchObject({ ni: { from: null, to: "<0.01" } });

    // The same again changes nothing; a plain figure drops the "<".
    expect((await saveRows([{ id, ni: "<0.01" }])).status).toBe(200);
    expect(await prisma.labRecordAudit.count({ where: { labRecordId: id } })).toBe(1);
    expect((await saveRows([{ id, ni: 0.01 }])).status).toBe(200);
    expect((await stored(id)).belowLimit).toEqual([]);
  });

  it("reads <0.01 from a pasted sheet", async () => {
    const { id, ident } = await aSample();
    const sheet = await paste(`Sample ID\tNi\tCo\n${ident}\t1,62\t< 0,01`);
    expect(sheet.status).toBe(200);
    const record = await stored(id);
    expect([Number(record.ni), Number(record.co), record.belowLimit]).toEqual([1.62, 0.01, ["co"]]);
  });

  it("refuses a BLANK sample's Ni over 0.5 from the grid, but takes 0.5", async () => {
    const { id } = await aSample(true);
    const refused = await saveRows([{ id, ni: 0.6 }]);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("blank_ni");
    expect((await stored(id)).ni).toBeNull();
    expect((await saveRows([{ id, ni: 0.5 }])).status).toBe(200);
  });

  it("refuses it on a new sub-sample of a BLANK too", async () => {
    const { id } = await aSample(true);
    const refused = await saveRows([{ parentId: id, subCode: "-20", ni: 0.9 }]);
    expect(refused.status).toBe(422);
  });

  it("refuses it from the record dialog", async () => {
    const { id } = await aSample(true);
    const response = await edit(request(`/api/lab-records/${id}`, "PATCH", { ni: 0.7 }), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(422);
    // Not a BLANK: any Ni will do.
    const other = await aSample();
    const fine = await edit(request(`/api/lab-records/${other.id}`, "PATCH", { ni: "<0.7" }), {
      params: Promise.resolve({ id: other.id }),
    });
    expect(fine.status).toBe(200);
    expect((await fine.json()).data).toMatchObject({ ni: 0.7, belowLimit: ["ni"] });
  });

  it("marks the Ni cell of a pasted BLANK sample and of the XRF's BLANK reading", async () => {
    const { ident } = await aSample(true);
    const sheet = await paste(`Sample ID\tNi\n${ident}\t0.8`, false);
    expect(sheet.body.data.summary.invalid).toBe(1);
    expect(sheet.body.data.rows[0]).toMatchObject({ status: "invalid", field: "ni" });

    // Never written: a preview of a reading measured long ago.
    const control = await paste("Sample ID\tMeasurement Finished\tNi\nBLANK\t1/4/2000 3:17\t0.9", false);
    expect(control.body.data.rows[0]).toMatchObject({ status: "invalid", field: "ni" });
    const clean = await paste("Sample ID\tMeasurement Finished\tNi\nBLANK\t1/4/2000 3:17\t0.02", false);
    expect(clean.body.data.rows[0]).toMatchObject({ status: "create", control: true });
  });

  it("keeps the phone's MC box, ticked unless the preparator unticks it", async () => {
    const { code, id } = await aSample();
    expect((await stored(id)).needsMc).toBe(true);
    const response = await saveIdentity(request(`/api/samples/${code}/identity`, "PATCH", { needsMc: false }), {
      params: Promise.resolve({ code }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).data.labRecord.needsMc).toBe(false);
    expect((await stored(id)).needsMc).toBe(false);
    const audit = await prisma.labRecordAudit.findFirst({ where: { labRecordId: id } });
    expect(audit?.changes).toMatchObject({ needsMc: { from: true, to: false } });
  });
});
