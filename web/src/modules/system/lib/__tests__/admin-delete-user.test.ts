import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/core/lib/prisma";

/**
 * Deleting an account: only one that has done no work, only one the caller
 * manages, never one's own. Against the real database; skipped when there is
 * none.
 */

const session = { userId: "", name: "Admin", email: "", role: "ADMIN" as string, department: "LAB" as string | null, sessionId: "" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { DELETE: deleteUser } = await import("@/app/api/(system)/users/[id]/route");

function remove(id: string) {
  return deleteUser(new NextRequest(`http://localhost/api/users/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  });
}

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

if (!reachable) {
  console.warn("[admin-delete-user] skipped: no database reachable");
}

describe.skipIf(!reachable)("deleting an account", () => {
  const tag = `du${Date.now().toString(36)}`;
  const users: string[] = [];
  const samples: string[] = [];
  let admin = "";
  let superAdmin = "";

  async function person(name: string, role: string, department: "LAB" | "EKSPLORASI" | null) {
    const user = await prisma.user.create({
      data: {
        name,
        email: `${tag}-${name.toLowerCase().replace(/\W+/g, "-")}@test.invalid`,
        password: await bcrypt.hash("Secret123!", 4),
        role: role as never,
        department,
      },
    });
    users.push(user.id);
    return user.id;
  }

  function actAs(id: string, role: string, department: string | null) {
    Object.assign(session, { userId: id, role, department });
  }

  beforeAll(async () => {
    admin = await person("Lab Admin", "ADMIN", "LAB");
    superAdmin = await person("Super", "SUPER_ADMIN", null);
  });

  afterAll(async () => {
    await prisma.sample.deleteMany({ where: { id: { in: samples } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it("deletes an unused account, its sessions with it", async () => {
    actAs(admin, "ADMIN", "LAB");
    const fresh = await person("Fresh", "PREPARATOR", "LAB");
    await prisma.userSession.create({ data: { userId: fresh, client: "MOBILE" } });

    const response = await remove(fresh);

    expect(response.status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: fresh } })).toBeNull();
    expect(await prisma.userSession.count({ where: { userId: fresh } })).toBe(0);
  });

  it("keeps an account that has done work, and says why", async () => {
    actAs(admin, "ADMIN", "LAB");
    const worker = await person("Worker", "DATABASE", "LAB");
    const sample = await prisma.sample.create({
      data: { sampleCode: `${tag}-S1`, status: "PENDING", createdById: worker },
    });
    samples.push(sample.id);

    const response = await remove(worker);

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("HAS_HISTORY");
    expect(await prisma.user.findUnique({ where: { id: worker } })).not.toBeNull();
  });

  it("will not delete one's own account", async () => {
    actAs(admin, "ADMIN", "LAB");
    expect((await remove(admin)).status).toBe(400);
    expect(await prisma.user.findUnique({ where: { id: admin } })).not.toBeNull();
  });

  it("does not reach an account outside the caller's charge", async () => {
    actAs(admin, "ADMIN", "LAB");
    const other = await person("Explorer Admin", "ADMIN", "EKSPLORASI");

    expect((await remove(other)).status).toBe(404);
    expect(await prisma.user.findUnique({ where: { id: other } })).not.toBeNull();
  });

  it("lets the super admin delete an unused department admin", async () => {
    actAs(superAdmin, "SUPER_ADMIN", null);
    const spare = await person("Spare Admin", "ADMIN", "LAB");

    expect((await remove(spare)).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: spare } })).toBeNull();
  });
});
