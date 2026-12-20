import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { prisma } from "@/core/lib/prisma";
import { BARGING_SUB_CODES } from "@/modules/lab/lib/samples/barging-subs";

/**
 * A barging sample on the phone and on the Formulir Analysis Result: its
 * moisture weighing is kept on its three MC subs alone, and it is exported as
 * its nine subs, numbered as samples, without its title -- whether or not the
 * subs were asked for. Against the real database; skipped when there is none.
 */

const session = { userId: "", name: "Database test", email: "", role: "DATABASE" as const, department: "LAB" as const, sessionId: "test" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { GET: readWeights, PATCH: phoneWeights } = await import("@/app/api/(lab)/samples/[code]/weights/route");
const { GET: exportRecords } = await import("@/app/api/(lab)/lab-records/export/route");
const { loadOfflinePack } = await import("@/modules/lab/lib/samples/offline-pack");

function json(url: string, method: string, body: unknown) {
  const text = JSON.stringify(body);
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: text,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
  });
}

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[barging-mc-export] skipped: no database reachable");
}

describe.skipIf(!reachable)("a barging sample's MC and its export", () => {
  const tag = `BGX${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { users: [] as string[], samples: [] as string[], options: [] as string[] };
  /** Codes: a new barging sample, one weighed on its title before, and a plain one. */
  /** And one with no place, weighed on its title before and on its MC-2 since. */
  const code = { bg: `${tag}-1`, old: `${tag}-2`, plain: `${tag}-3`, loose: `${tag}-4` };
  const ident = {
    bg: `MOL BG/${tag}/779.1`,
    old: `MOL BG/${tag}/779.2`,
    plain: `MOL/${tag}/779.3`,
    loose: `BG/${tag}/SL6/75`,
  };
  const titleOf = new Map<string, string>();

  const weigh = (sampleCode: string, body: unknown) =>
    phoneWeights(json(`/api/samples/${sampleCode}/weights`, "PATCH", body), { params: Promise.resolve({ code: sampleCode }) });
  const read = async (sampleCode: string) =>
    (
      await (
        await readWeights(new NextRequest(`http://localhost/api/samples/${sampleCode}/weights`), {
          params: Promise.resolve({ code: sampleCode }),
        })
      ).json()
    ).data;
  const subsOf = (sampleCode: string) =>
    prisma.labRecord.findMany({ where: { parentId: titleOf.get(sampleCode) }, orderBy: { subCode: "asc" } });
  const preview = async (subs: boolean) => {
    const response = await exportRecords(
      new NextRequest(
        `http://localhost/api/lab-records/export?format=preview&search=${tag}&columns=rowNo,sampleIdent,mc${subs ? "&subs=include" : ""}`
      )
    );
    expect(response.status).toBe(200);
    return (await response.json()).data as { rows: { sub: boolean; cells: Record<string, unknown> }[] };
  };

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { name: `${tag} Database`, email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "DATABASE", department: "LAB" as const },
    });
    created.users.push(user.id);
    session.userId = user.id;

    const option = async (kind: "PLACE" | "NON_PROD", optionCode: string) => {
      const found = await prisma.masterOption.findFirst({ where: { kind, code: optionCode } });
      if (found) return found.id;
      const made = await prisma.masterOption.create({ data: { kind, code: optionCode } });
      created.options.push(made.id);
      return made.id;
    };
    const placeId = await option("PLACE", "MOL");
    const bargingId = await option("NON_PROD", "BG");
    const wetPrep = (await prisma.stage.findFirst({ where: { key: "WET_PREP" } }))!;

    const make = async (key: keyof typeof code, sampleNo: number, subCodes: readonly string[], weighed = false) => {
      const sample = await prisma.sample.create({
        data: { sampleCode: code[key], status: "IN_PROGRESS", createdById: user.id, currentStageId: wetPrep.id },
      });
      created.samples.push(sample.id);
      const barging = key !== "plain";
      const identity = {
        placeId: key === "loose" ? null : placeId,
        nonProdId: barging ? bargingId : null,
        bargingNo: tag,
        sequenceNo: "779",
        sampleNo,
      };
      const title = await prisma.labRecord.create({
        data: {
          sampleId: sample.id,
          labCode: `${tag}.${sampleNo}`,
          shiftDate: new Date("2000-12-17T00:00:00Z"),
          sequence: (Date.now() % 100_000) * 100 + sampleNo,
          sampleIdent: ident[key],
          ...identity,
          ...(weighed ? { wp: 579, w0: 2810, wd: 1922 } : {}),
        },
      });
      titleOf.set(code[key], title.id);
      for (const subCode of subCodes) {
        await prisma.labRecord.create({
          data: {
            parentId: title.id,
            subCode,
            labCode: `${tag}.${sampleNo} (${subCode})`,
            shiftDate: title.shiftDate,
            sampleIdent: `${ident[key]} (${subCode})`,
            ...identity,
            // The default and ORI ones hold the assay.
            ni: subCode.startsWith("MC") ? null : 1.5,
            ...(key === "loose" && subCode === "MC-2" ? { wp: 500, w0: 2500, wd: 2000 } : {}),
          },
        });
      }
    };
    await make("bg", 1, [...BARGING_SUB_CODES, "-20"]);
    await make("old", 2, BARGING_SUB_CODES, true);
    await make("plain", 3, ["-20"]);
    await make("loose", 4, BARGING_SUB_CODES, true);
  });

  afterAll(async () => {
    const queued = await prisma.labRecord.findMany({ where: { labCode: { startsWith: tag } }, select: { id: true } });
    await prisma.odooSyncQueue.deleteMany({ where: { labRecordId: { in: queued.map((record) => record.id) } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    await prisma.labRecordAudit.deleteMany({ where: { changedById: { in: created.users } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    for (const id of created.options) await prisma.masterOption.delete({ where: { id } });
  });

  it("keeps a barging sample's weighing on its three MC subs, and only there", async () => {
    const since = new Date(Date.now() - 1000);
    const response = await weigh(code.bg, { wp: 564.5, w0: 3131.5, wd: 2276 });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ wp: 564.5, w0: 3131.5, wd: 2276 });

    const title = await prisma.labRecord.findUniqueOrThrow({ where: { id: titleOf.get(code.bg) } });
    expect([title.wp, title.w0, title.wd]).toEqual([null, null, null]);
    for (const sub of await subsOf(code.bg)) {
      const weights = [sub.wp, sub.w0, sub.wd].map((value) => (value === null ? null : Number(value)));
      expect(weights, sub.subCode ?? "").toEqual(sub.subCode!.startsWith("MC") ? [564.5, 3131.5, 2276] : [null, null, null]);
    }
    const audits = await prisma.labRecordAudit.count({
      where: { changedById: session.userId, labRecord: { parentId: titleOf.get(code.bg) } },
    });
    expect(audits).toBe(3);

    // One weight changed later: the three still agree.
    expect((await weigh(code.bg, { wd: 2270 })).status).toBe(200);
    expect(await read(code.bg)).toMatchObject({ wp: 564.5, w0: 3131.5, wd: 2270 });
    const wds = (await subsOf(code.bg)).filter((sub) => sub.subCode!.startsWith("MC")).map((sub) => Number(sub.wd));
    expect(wds).toEqual([2270, 2270, 2270]);

    // The phones hear of it, with the weighing read the same way.
    const pack = await loadOfflinePack({ since, hide: false });
    expect(pack.samples.find((sample) => sample.sampleCode === code.bg)).toMatchObject({ wp: 564.5, w0: 3131.5, wd: 2270 });
  });

  it("shows a barging sample weighed on its title before as it was, then moves it on the next save", async () => {
    expect(await read(code.old)).toMatchObject({ wp: 579, w0: 2810, wd: 1922 });

    expect((await weigh(code.old, { wd: 1925 })).status).toBe(200);
    const mc = (await subsOf(code.old)).filter((sub) => sub.subCode!.startsWith("MC"));
    expect(mc.map((sub) => [Number(sub.wp), Number(sub.w0), Number(sub.wd)])).toEqual([
      [579, 2810, 1925],
      [579, 2810, 1925],
      [579, 2810, 1925],
    ]);
  });

  it("keeps any other sample's weighing on its own record", async () => {
    expect((await weigh(code.plain, { wp: 500, w0: 2500, wd: 2000 })).status).toBe(200);
    const title = await prisma.labRecord.findUniqueOrThrow({ where: { id: titleOf.get(code.plain) } });
    expect(Number(title.wd)).toBe(2000);
    const [sub] = await subsOf(code.plain);
    expect(sub.wd).toBeNull();
  });

  it("exports a barging sample as its nine subs, numbered, with or without subs asked for", async () => {
    const bargingRows = (rows: { cells: Record<string, unknown> }[]) =>
      rows.filter((row) => String(row.cells.sampleIdent).startsWith(ident.bg));

    for (const subs of [false, true]) {
      const { rows } = await preview(subs);
      const idents = rows.map((row) => row.cells.sampleIdent);
      expect(idents, `subs=${subs}`).not.toContain(ident.bg);
      expect(idents).not.toContain(ident.old);
      expect(idents).not.toContain(`${ident.bg} (-20)`);

      const nine = bargingRows(rows);
      expect(nine.map((row) => row.cells.sampleIdent)).toEqual(BARGING_SUB_CODES.map((sub) => `${ident.bg} (${sub})`));
      // Rows of their own: numbered, one after another.
      const numbers = nine.map((row) => row.cells.rowNo as number);
      expect(numbers.every((number) => typeof number === "number")).toBe(true);
      expect(numbers).toEqual(numbers.map((_, index) => numbers[0] + index));
      // The MC on the MC subs alone.
      expect(nine.map((row) => row.cells.mc !== null)).toEqual(BARGING_SUB_CODES.map((sub) => sub.startsWith("MC")));

      // A plain sample keeps its title, and its sub only when asked for.
      expect(idents).toContain(ident.plain);
      expect(idents.includes(`${ident.plain} (-20)`)).toBe(subs);
    }
  });
  it("closes a barging sample's nine with one average, though its Sample ID has no place", async () => {
    const response = await exportRecords(
      new NextRequest(`http://localhost/api/lab-records/export?format=xlsx&search=${tag}&columns=rowNo,sampleIdent,ni`)
    );
    expect(response.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await response.arrayBuffer()) as unknown as ExcelJS.Buffer);

    // Every row of the sheet the loose sample is on, as its Sample cell reads.
    const sheet = workbook.worksheets.find((each) => {
      let found = false;
      each.eachRow((row) => {
        if (row.values && JSON.stringify(row.values).includes(ident.loose)) found = true;
      });
      return found;
    })!;
    const labels: (string | null)[] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const cell = (row.values as unknown[]).find((value) => typeof value === "string" && value.startsWith(ident.loose));
      labels.push((cell as string | undefined) ?? null);
    });
    const first = labels.indexOf(`${ident.loose} (1)`);
    expect(labels.slice(first, first + 9)).toEqual(BARGING_SUB_CODES.map((sub) => `${ident.loose} (${sub})`));
    // The row after the ninth is the average, and the only one: nothing between the nine.
    expect(labels[first + 9]).toBeNull();
  });

  it("moves a weighing kept on a barging title onto its MC subs, keeping one a sub already has", async () => {
    const sql = readFileSync(
      join(process.cwd(), "prisma/migrations/20261222090000_barging_mc_to_subs/migration.sql"),
      "utf8"
    );
    const statements = sql
      .split(";")
      .map((statement) => statement.replace(/^--.*$/gm, "").trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);

    const title = await prisma.labRecord.findUniqueOrThrow({ where: { id: titleOf.get(code.loose) } });
    expect([title.wp, title.w0, title.wd]).toEqual([null, null, null]);
    const weighings = Object.fromEntries(
      (await subsOf(code.loose)).map((sub) => [
        sub.subCode,
        [sub.wp, sub.w0, sub.wd].map((value) => (value === null ? null : Number(value))),
      ])
    );
    expect(weighings["MC-1"]).toEqual([579, 2810, 1922]);
    expect(weighings["MC-2"]).toEqual([500, 2500, 2000]);
    expect(weighings["MC-3"]).toEqual([579, 2810, 1922]);
    expect(weighings["ORI-1"]).toEqual([null, null, null]);
    expect(weighings["1"]).toEqual([null, null, null]);
  });
});
