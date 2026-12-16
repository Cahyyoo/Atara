import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * A BLANK is prepared again and again with the same identity, so many barcodes
 * may share its Sample ID -- on the phone, in the web's bulk identity and when
 * barcodes are generated with it. Any other Sample ID is still one sample's.
 * Against the real database (skipped when there is none).
 */

const session = { userId: "", name: "Blank test", email: "", role: "PREPARATOR" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { PATCH: editIdentity } = await import("@/app/api/(lab)/samples/[code]/identity/route");
const { applyBulkIdentity } = await import("@/modules/lab/lib/records/bulk-identity");
const { createSamplesWithLabCodes } = await import("@/modules/lab/lib/samples/sample-creation");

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

if (!reachable) console.warn("[sample-ident-repeatable-db] skipped: no database reachable");

describe.skipIf(!reachable)("a BLANK's Sample ID shared by many barcodes", () => {
  const tag = `BK${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { samples: [] as string[], options: [] as string[] };
  let placeId = "";
  let blankId = "";
  let seq = 0;

  /** A barcode with no identity yet. */
  async function barcode() {
    seq += 1;
    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-${seq}`,
        createdById: session.userId,
        labRecord: { create: { shiftDate: new Date("2000-12-18T00:00:00Z") } },
      },
      include: { labRecord: true },
    });
    created.samples.push(sample.id);
    return { code: sample.sampleCode, id: sample.labRecord!.id };
  }
  const identOf = async (id: string) => (await prisma.labRecord.findUniqueOrThrow({ where: { id } })).sampleIdent;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" },
    });
    session.userId = user.id;
    placeId = (await prisma.masterOption.findFirstOrThrow({ where: { kind: "PLACE", isActive: true } })).id;
    const found = await prisma.masterOption.findUnique({ where: { kind_code: { kind: "NON_PROD", code: "BLANK" } } });
    if (found) blankId = found.id;
    else {
      blankId = (await prisma.masterOption.create({ data: { kind: "NON_PROD", code: "BLANK" } })).id;
      created.options.push(blankId);
    }
  });

  afterAll(async () => {
    const records = await prisma.labRecord.findMany({ where: { sampleId: { in: created.samples } }, select: { id: true } });
    const ids = records.map((record) => record.id);
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.labRecordAudit.deleteMany({ where: { labRecordId: { in: ids } } });
    await prisma.sampleLog.deleteMany({ where: { sampleId: { in: created.samples } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.masterOption.deleteMany({ where: { id: { in: created.options } } });
    await prisma.user.delete({ where: { id: session.userId } });
  });

  it("lets two barcodes take the same BLANK Sample ID on the phone", async () => {
    const [first, second] = [await barcode(), await barcode()];
    const body = { placeId, nonProdId: blankId, bargingNo: tag };
    expect((await identity(first.code, body)).status).toBe(200);
    expect((await identity(second.code, { ...body, dryRun: true })).status).toBe(200);
    expect((await identity(second.code, body)).status).toBe(200);
    expect(await identOf(second.id)).toBe(await identOf(first.id));
    expect(await identOf(first.id)).toContain("BLANK");
  });

  it("still refuses an ordinary Sample ID already in use on the phone", async () => {
    const [first, second] = [await barcode(), await barcode()];
    const body = { placeId, bargingNo: `${tag}N` };
    expect((await identity(first.code, body)).status).toBe(200);
    expect((await identity(second.code, body)).status).toBe(409);
    expect(await identOf(second.id)).toBeNull();
  });

  it("lets bulk identity give many records one BLANK Sample ID", async () => {
    const records = [await barcode(), await barcode()];
    const result = await applyBulkIdentity({
      groups: [{ ids: records.map((record) => record.id), set: { placeId, nonProdId: blankId, bargingNo: `${tag}B` } }],
      userId: session.userId,
    });
    expect(result.clashes).toEqual([]);
    expect(result.updated).toBe(2);
    const [a, b] = await Promise.all(records.map((record) => identOf(record.id)));
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it("still names an ordinary Sample ID repeated in bulk identity as a clash", async () => {
    const records = [await barcode(), await barcode()];
    const result = await applyBulkIdentity({
      groups: [{ ids: records.map((record) => record.id), set: { placeId, bargingNo: `${tag}C` } }],
      dryRun: true,
      userId: session.userId,
    });
    expect(result.clashes).toHaveLength(1);
  });

  it("generates barcodes that share a BLANK Sample ID", async () => {
    const blank = { placeId, nonProdId: blankId, bargingNo: `${tag}G` };
    const made = await createSamplesWithLabCodes({ identities: [blank, blank], createdById: session.userId });
    created.samples.push(...made.map((sample) => sample.id));
    expect(made).toHaveLength(2);
    expect(made[0].labRecord?.sampleIdent).toBe(made[1].labRecord?.sampleIdent);

    await expect(
      createSamplesWithLabCodes({ identities: [{ placeId, bargingNo: `${tag}G` }, { placeId, bargingNo: `${tag}G` }], createdById: session.userId })
    ).rejects.toThrow(/repeated/);
  });
});
