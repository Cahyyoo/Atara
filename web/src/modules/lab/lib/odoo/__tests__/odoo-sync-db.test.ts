import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/core/lib/prisma";
import { enqueueOdooDelete, enqueueOdooSync, enqueueOdooSyncForSamples } from "@/modules/lab/lib/odoo/odoo-queue";
import { syncOnce } from "@/modules/lab/lib/odoo/odoo-sync-worker";
import { OdooError, type OdooClient } from "@/modules/lab/lib/odoo/odoo-client";

/**
 * The Odoo queue and its worker against the real database, with a fake Odoo:
 * a record queued twice is sent once, a change made while it is being sent
 * waits for the next round, a failure waits longer, and one record Odoo
 * refuses holds up none of the others. Skipped when there is no database.
 */

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[odoo-sync-db] skipped: no database reachable");
}

describe.skipIf(!reachable)("sending lab records to Odoo", () => {
  const tag = `O${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const created = { samples: [] as string[], user: "" };
  let seq = 0;
  const env = { ...process.env };

  async function barcode() {
    seq += 1;
    const sample = await prisma.sample.create({
      data: { sampleCode: `${tag}-${seq}`, status: "PENDING", createdById: created.user },
    });
    created.samples.push(sample.id);
    return prisma.labRecord.create({
      data: {
        sampleId: sample.id,
        labCode: `${tag}.${seq}`,
        shiftDate: new Date("2000-01-05T00:00:00Z"),
        sequence: (Date.now() % 100_000) * 100 + seq,
      },
    });
  }

  /** A fake Odoo that records what it was sent and answers with `behave`. */
  function fakeClient(behave: (method: string, args: unknown[]) => unknown = () => []) {
    const sent: { method: string; args: unknown[] }[] = [];
    const client: OdooClient = {
      authenticate: async () => 1,
      call: async <T,>(_model: string, method: string, args: unknown[]) => {
        sent.push({ method, args });
        return (await behave(method, args)) as T;
      },
    };
    return { client, sent };
  }

  const queued = () => prisma.odooSyncQueue.findMany({ where: { labCode: { startsWith: tag } }, orderBy: { labCode: "asc" } });

  beforeAll(async () => {
    process.env.ODOO_URL = "http://odoo.test";
    process.env.ODOO_DB = "test";
    process.env.ODOO_USERNAME = "atara";
    process.env.ODOO_API_KEY = "key";
    const user = await prisma.user.create({
      data: { name: "Odoo test", email: `${tag.toLowerCase()}@test.invalid`, password: "x", role: "DATABASE", department: "LAB" as const },
    });
    created.user = user.id;
  });

  beforeEach(async () => {
    await prisma.odooSyncQueue.deleteMany({ where: { labCode: { startsWith: tag } } });
  });

  afterAll(async () => {
    process.env = env;
    await prisma.odooSyncQueue.deleteMany({ where: { labCode: { startsWith: tag } } });
    await prisma.sample.deleteMany({ where: { id: { in: created.samples } } });
    if (created.user) await prisma.user.delete({ where: { id: created.user } });
  });

  it("queues a record once however often it changes, and a sample's records with their subs", async () => {
    const record = await barcode();
    const sub = await prisma.labRecord.create({
      data: { labCode: `${record.labCode}(-20)`, shiftDate: record.shiftDate, parentId: record.id, subCode: "-20" },
    });
    await enqueueOdooSync(prisma, [record.id]);
    await enqueueOdooSync(prisma, [record.id, record.id]);
    expect(await queued()).toHaveLength(1);

    await enqueueOdooSyncForSamples(prisma, [record.sampleId!]);
    expect((await queued()).map((row) => row.labRecordId).sort()).toEqual([record.id, sub.id].sort());
  });

  it("sends a queued record as it is now and empties the queue; a deleted one is unlinked", async () => {
    const record = await barcode();
    await prisma.labRecord.update({ where: { id: record.id }, data: { ni: "1.5" } });
    await enqueueOdooSync(prisma, [record.id]);
    await enqueueOdooDelete(prisma, [{ id: `${tag}-gone`, labCode: `${tag}.gone` }]);

    const { client, sent } = fakeClient();
    // At least these two: other test files queue records of their own while this runs.
    const result = await syncOnce(client);
    expect(result.failed).toBe(0);
    expect(result.sent).toBeGreaterThanOrEqual(2);
    const upserted = sent
      .filter((call) => call.method === "atara_upsert")
      .flatMap((call) => call.args[0] as { atara_id: string; ni: number }[]);
    expect(upserted.find((row) => row.atara_id === record.id)).toMatchObject({ ni: 1.5 });
    const unlinked = sent.filter((call) => call.method === "atara_unlink").flatMap((call) => call.args[0] as string[]);
    expect(unlinked).toContain(`${tag}-gone`);
    expect(await queued()).toEqual([]);
  });

  it("keeps a record changed again while it was being sent, for the next round", async () => {
    const record = await barcode();
    await enqueueOdooSync(prisma, [record.id]);
    const { client } = fakeClient(async () => {
      // Another save lands while Odoo is still answering.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await enqueueOdooSync(prisma, [record.id]);
      return [];
    });
    await syncOnce(client);
    const [row] = await queued();
    expect(row).toMatchObject({ labRecordId: record.id, claimedUntil: null, attempts: 0 });
  });

  it("waits longer after each failure, and keeps the reason", async () => {
    const record = await barcode();
    await enqueueOdooSync(prisma, [record.id]);
    const now = new Date();
    const { client } = fakeClient(() => {
      throw new OdooError("Odoo is unreachable at http://odoo.test: fetch failed", "transport");
    });
    expect(await syncOnce(client, now)).toEqual({ sent: 0, failed: 1 });
    const [row] = await queued();
    expect(row.attempts).toBe(1);
    expect(row.lastError).toContain("unreachable");
    expect(row.nextAttemptAt.getTime() - now.getTime()).toBe(5_000);
    // Not due yet: the next round leaves it alone.
    expect(await syncOnce(client, new Date(now.getTime() + 1_000))).toEqual({ sent: 0, failed: 0 });
  });

  it("sends the others one by one when Odoo refuses one record of a batch", async () => {
    const good = await barcode();
    const bad = await barcode();
    await enqueueOdooSync(prisma, [good.id, bad.id]);
    const { client } = fakeClient((_method, args) => {
      const rows = args[0] as { atara_id: string }[];
      if (rows.some((row) => row.atara_id === bad.id)) throw new OdooError("ValidationError: bad value", "server");
      return rows.map((row) => row.atara_id);
    });
    expect(await syncOnce(client)).toEqual({ sent: 1, failed: 1 });
    expect((await queued()).map((row) => row.labRecordId)).toEqual([bad.id]);
  });
});
