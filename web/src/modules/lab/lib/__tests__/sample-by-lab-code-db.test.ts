import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";

/**
 * A preparator may type a sample's Lab Code (SPR.QLAB...) on the phone instead
 * of its barcode: the sample is looked up by either. Runs against the real
 * database; skipped when there is none.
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

const { GET } = await import("@/app/api/(lab)/samples/[code]/route");

function get(code: string) {
  const encoded = encodeURIComponent(code);
  return GET(new NextRequest(`http://localhost/api/samples/${encoded}`), { params: Promise.resolve({ code: encoded }) });
}

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[sample-by-lab-code] skipped: no database reachable");
}

describe.skipIf(!reachable)("a sample looked up by its Lab Code", () => {
  const tag = `LC${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const labCode = `SPR.QLAB.${tag}.001`;
  const created = { users: [] as string[], samples: [] as string[] };

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Preparator`, email: `${tag.toLowerCase()}-pr@test.invalid`, password: "x", role: "PREPARATOR", department: "LAB" as const },
    });
    created.users.push(user.id);
    session.userId = user.id;

    const sample = await prisma.sample.create({
      data: {
        sampleCode: `${tag}-1`,
        createdById: user.id,
        labRecord: {
          create: { labCode, shiftDate: new Date("2000-12-18T00:00:00Z"), sequence: (Date.now() % 100_000) * 100 + 1 },
        },
      },
      include: { labRecord: true },
    });
    created.samples.push(sample.id);
    await prisma.labRecord.create({
      data: {
        labCode: `${labCode} (1)`,
        shiftDate: new Date("2000-12-18T00:00:00Z"),
        parentId: sample.labRecord!.id,
        subCode: "1",
      },
    });
  });

  afterAll(async () => {
    await prisma.labRecord.deleteMany({ where: { labCode: `${labCode} (1)` } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  });

  it("finds the sample, answering with its barcode", async () => {
    const response = await get(labCode);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ sampleCode: `${tag}-1`, labRecord: { labCode } });
  });

  it("still finds it by its barcode", async () => {
    const response = await get(`${tag}-1`);
    expect(response.status).toBe(200);
    expect((await response.json()).data.sampleCode).toBe(`${tag}-1`);
  });

  it("finds nothing for a sub-sample's Lab Code, or one that does not exist", async () => {
    expect((await get(`${labCode} (1)`)).status).toBe(404);
    expect((await get(`SPR.QLAB.${tag}.999`)).status).toBe(404);
  });
});
