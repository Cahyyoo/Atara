import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import { controlIdentOf } from "@/modules/lab/lib/records/control-reading";
import { toShiftDateInputValue } from "@/modules/lab/lib/stages/shift-date";

/**
 * Readings of a reference sample ("O184"), which check that the XRF still
 * reads true: stored without a barcode or a lab code, listed among the samples
 * by the time they were measured, and counted among none of them.
 */

// Keyed by Sample ID, as for a role that is shown it: the analyst's own
// import is keyed by Lab Code (analyst-ident-hidden-db.test.ts).
const session = { userId: "", name: "Control test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { POST: importSheet } = await import("@/app/api/(lab)/lab-records/import/route");
const { GET: list } = await import("@/app/api/(lab)/lab-records/route");
const { GET: exportSheet } = await import("@/app/api/(lab)/lab-records/export/route");
const { DELETE: removeSubs } = await import("@/app/api/(lab)/lab-records/subs/route");
const { PATCH: bulk } = await import("@/app/api/(lab)/lab-records/bulk/route");
const { PATCH: edit } = await import("@/app/api/(lab)/lab-records/[id]/route");
const { loadRecordHistory } = await import("@/modules/lab/lib/records/lab-record-history");
const { backupSection } = await import("@/modules/lab/backup-sheets");

function request(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

const paste = async (csv: string, flags: Record<string, unknown> = {}) => {
  const response = await importSheet(request("/api/lab-records/import", "POST", { csv, apply: true, ...flags }));
  return { status: response.status, body: await response.json() };
};

describe("which Sample IDs may be a reference sample", () => {
  it("takes any letters and digits with nothing between", () => {
    for (const key of ["O184", "O187", "O189", "O192", "O999", "o184 ", "O184A", "OREAS184", "STD-1"]) {
      expect(controlIdentOf(key)).toBe(key.trim().toUpperCase());
    }
  });

  it("takes the controls written as a word alone", () => {
    for (const key of ["OREAS", "oreas ", "Oreas", "BLANK", " Blank"]) {
      expect(controlIdentOf(key)).toBe(key.trim().toUpperCase());
    }
  });

  it("never takes what could be a sample, a lab code or a barcode mistyped", () => {
    for (const key of [
      "MOL LIM 3/A4/22710/5200.1",
      "MOL/919",
      "MOL 919",
      "BG/936/44 (200)",
      "SPR.QLAB.20260918.001",
      "SMPL-2026-00001",
      "LAM",
      "NOPE",
      "184",
      "",
    ]) {
      expect(controlIdentOf(key)).toBeNull();
    }
  });
});

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[control-readings] skipped: no database reachable");
}

describe.skipIf(!reachable)("control readings against the database", () => {
  // Digits of its own, so nothing real is touched: "CTLAB10123".
  const digits = String(Date.now()).slice(-4);
  const name = (n: number) => `CTRLT${n}${digits}`;
  let user = "";

  const HEADER = "Sample ID\tMeasurement Finished\tNi\tFe\tCo\tSiO2";
  // The sheet as it was sent: each reference measured twice, minutes apart.
  const SHEET = [
    HEADER,
    `${name(1)}\t1/4/2000 9:33\t1.01\t27.23\t0.094\t40.88`,
    `${name(1)}\t1/4/2000 9:38\t1.01\t27.21\t0.093\t41.05`,
    `${name(2)}\t1/4/2000 9:46\t1.37\t13.47\t0.045\t46.91`,
    `${name(2)}\t1/4/2000 9:51\t1.37\t13.46\t0.045\t46.93`,
    `${name(3)}\t1/4/2000 9:59\t1.5\t10.62\t0.031\t43.76`,
    `${name(3)}\t1/4/2000 10:05\t1.5\t10.62\t0.031\t43.67`,
    `${name(4)}\t1/4/2000 10:13\t1.79\t12.72\t0.039\t43.44`,
    `${name(4)}\t1/4/2000 10:18\t1.79\t12.69\t0.039\t43.37`,
  ].join("\n");
  const mine = { controlIdent: { endsWith: digits, startsWith: "CTRLT" } };
  const stored = () => prisma.labRecord.findMany({ where: mine, orderBy: { measurementFinished: "asc" } });

  async function listed(params: Record<string, string>) {
    const response = await list(new NextRequest(`http://localhost/api/lab-records?${new URLSearchParams(params)}`));
    const body = await response.json();
    return body.data.records as {
      controlIdent: string | null;
      labCode: string | null;
      measurementFinished: string;
      sample: { sampleCode: string };
    }[];
  }

  beforeAll(async () => {
    const row = await prisma.user.create({
      data: { name: "Control test", email: `control${digits}@test.invalid`, password: "x", role: "ANALISIS", department: "LAB" as const },
    });
    user = row.id;
    session.userId = user;
  });

  afterAll(async () => {
    await prisma.labRecord.deleteMany({ where: mine });
    if (user) await prisma.user.delete({ where: { id: user } });
  });

  it("shows them as new readings before anything is written", async () => {
    const preview = await paste(SHEET, { apply: false });
    expect(preview.body.data.summary).toMatchObject({ total: 8, create: 8, control: 8, unknown: 0, invalid: 0, duplicate: 0 });
    expect(preview.body.data.rows[0]).toMatchObject({ line: 2, status: "create", control: true });
    expect(await stored()).toHaveLength(0);
  });

  it("stores one record per reading, without a sample or a lab code", async () => {
    expect((await paste(SHEET)).status).toBe(200);
    const rows = await stored();
    expect(rows.map((row) => row.controlIdent)).toEqual([1, 1, 2, 2, 3, 3, 4, 4].map(name));
    expect(rows.every((row) => row.sampleId === null && row.labCode === null && row.sampleIdent === null)).toBe(true);
    expect(Number(rows[1].fe)).toBe(27.21);
    // The day it was measured, on the lab's own clock.
    expect(toShiftDateInputValue(rows[0].shiftDate)).toBe("2000-01-04");
    expect(rows[0].measurementFinished!.toISOString()).toBe("2000-01-04T01:33:00.000Z");
  });

  it("changes nothing when the same sheet is pasted again, and asks before replacing", async () => {
    const again = await paste(SHEET);
    expect(again.body.data.summary).toMatchObject({ unchanged: 8, create: 0, control: 0 });
    expect(await stored()).toHaveLength(8);

    const other = `${HEADER}\n${name(1)}\t1/4/2000 9:33\t1.02\t27.23\t0.094\t40.88`;
    const refused = await paste(other);
    expect(refused).toMatchObject({ status: 409, body: { code: "overwrite" } });
    expect((await paste(other, { overwrite: true })).status).toBe(200);
    const rows = await stored();
    expect(rows).toHaveLength(8);
    expect(Number(rows[0].ni)).toBe(1.02);
  });

  it("is not held to looking like another reading", async () => {
    const twin = `${HEADER}\n${name(3)}\t1/4/2000 11:00\t1.5\t10.62\t0.031\t43.76`;
    const preview = await paste(twin, { apply: false });
    expect(preview.body.data.summary).toMatchObject({ create: 1, duplicate: 0 });
  });

  it("still leaves out a mistyped Sample ID, and a reading with no time or no result", async () => {
    const sheet = [
      HEADER,
      `MOL LIM 3/A4/${digits}\t1/4/2000 9:33\t1\t2\t3\t4`,
      `${name(5)}\t\t1\t2\t3\t4`,
      `${name(6)}\t1/4/2000 9:33\t\t\t\t`,
    ].join("\n");
    const preview = await paste(sheet, { apply: false });
    expect(preview.body.data.rows.map((row: { status: string }) => row.status)).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("is listed in the order it was measured, named by its reference", async () => {
    const query = { search: "CTRLT", sort: "measurementFinished", order: "asc", from: "2000-01-04", to: "2000-01-04" };
    for (const params of [query, { ...query, ready: "true", results: "present" }, { ...query, ident: "has" }]) {
      const rows = await listed(params);
      expect(rows.map((row) => row.controlIdent)).toEqual([1, 1, 2, 2, 3, 3, 4, 4].map(name));
      expect(rows[0].sample.sampleCode).toBe(name(1));
      const times = rows.map((row) => row.measurementFinished);
      expect(times).toEqual([...times].sort());
    }
    expect(await listed({ ...query, ident: "missing" })).toEqual([]);
    expect(await listed({ ...query, results: "missing" })).toEqual([]);
  });

  it("stays off the mine's own form", async () => {
    const response = await exportSheet(
      new NextRequest(`http://localhost/api/lab-records/export?format=preview&columns=sampleIdent,ni&search=CTRLT`)
    );
    expect((await response.json()).data.total).toBe(0);
  });

  it("is in the backup, under its own name", async () => {
    const sheet = backupSection.sheets().find((each) => each.name === "Samples")!;
    const found: unknown[] = [];
    for await (const row of sheet.rows()) {
      if (String(row.sampleCode).startsWith("CTRLT") && String(row.sampleCode).endsWith(digits)) found.push(row.ni);
    }
    expect(found).toHaveLength(8);
  }, 60_000);

  it("takes a typed correction, but no sample identity", async () => {
    const [first] = await stored();
    const typed = await bulk(request("/api/lab-records/bulk", "PATCH", { records: [{ id: first.id, zn: 0.02 }] }));
    expect(typed.status).toBe(200);
    expect((await loadRecordHistory(first.id, { includeDeleted: false }))!.length).toBeGreaterThan(0);

    const params = { params: Promise.resolve({ id: first.id }) };
    const named = await edit(request(`/api/lab-records/${first.id}`, "PATCH", { sequenceNo: "9" }), params);
    expect(named.status).toBe(422);
    const noted = await edit(request(`/api/lab-records/${first.id}`, "PATCH", { remarks: "drift check" }), params);
    expect(noted.status).toBe(200);
    expect(await prisma.labRecord.findUnique({ where: { id: first.id } })).toMatchObject({
      remarks: "drift check",
      labCode: null,
      sampleIdent: null,
    });
  });

  it("keeps OREAS and BLANK readings apart by the time they were measured", async () => {
    // Fixed names, so these are told from real readings by a day long past.
    const named = { controlIdent: { in: ["OREAS", "BLANK"] }, measurementFinished: { gte: new Date("2000-01-05"), lt: new Date("2000-01-06") } };
    await prisma.labRecord.deleteMany({ where: named });
    const sheet = [
      HEADER,
      "OREAS\t1/5/2000 9:33\t1.01\t27.23\t0.094\t40.88",
      "oreas\t1/5/2000 9:38\t1.02\t27.21\t0.093\t41.05",
      "BLANK\t1/5/2000 9:46\t0\t0.01\t0\t0",
      "Blank\t1/5/2000 9:51\t0\t0.02\t0\t0",
    ].join("\n");
    try {
      const preview = await paste(sheet, { apply: false });
      expect(preview.body.data.summary).toMatchObject({ total: 4, create: 4, control: 4, unknown: 0 });
      expect((await paste(sheet)).status).toBe(200);
      const rows = await prisma.labRecord.findMany({ where: named, orderBy: { measurementFinished: "asc" } });
      expect(rows.map((row) => row.controlIdent)).toEqual(["OREAS", "OREAS", "BLANK", "BLANK"]);
      expect(rows.every((row) => row.sampleId === null && row.labCode === null && row.sampleIdent === null)).toBe(true);
      expect(Number(rows[3].fe)).toBe(0.02);
      expect((await paste(sheet)).body.data.summary).toMatchObject({ unchanged: 4, create: 0 });
    } finally {
      await prisma.labRecord.deleteMany({ where: named });
    }
  });

  it("can be removed when it was a mistake", async () => {
    const [first] = await stored();
    const response = await removeSubs(request("/api/lab-records/subs", "DELETE", { ids: [first.id] }));
    expect(response.status).toBe(200);
    expect(await stored()).toHaveLength(7);
  });
});
