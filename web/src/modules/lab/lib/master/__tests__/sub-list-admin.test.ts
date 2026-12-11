import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/core/lib/prisma";
import type { Access } from "@/core/lib/auth/permissions";

/**
 * The sub-sample list is the lab admin's alone; the other lists still take a
 * new code from whoever fills in identities. Against the real database,
 * skipped when there is none.
 */

const session = { userId: "t", name: "Sub list test", email: "", sessionId: "test", role: "PREPARATOR", department: "LAB" } as {
  userId: string;
} & Access;
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { POST } = await import("@/app/api/(lab)/master-options/route");

const reachable = await prisma.user
  .count()
  .then(() => true)
  .catch(() => false);

describe.skipIf(!reachable)("adding a code to the sub-sample list", () => {
  const code = `T${Date.now().toString(36).toUpperCase().slice(-6)}`;

  async function add(role: Access["role"], kind: string) {
    session.role = role;
    const text = JSON.stringify({ kind, code: `${code}${role[0]}` });
    const response = await POST(
      new NextRequest("http://localhost/api/master-options", {
        method: "POST",
        body: text,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) },
      }),
      { params: Promise.resolve({}) }
    );
    return response.status;
  }

  afterAll(async () => {
    await prisma.masterOption.deleteMany({ where: { code: { startsWith: code } } });
  });

  it("is refused to the preparator and the database role", async () => {
    expect(await add("PREPARATOR", "SUB")).toBe(403);
    expect(await add("DATABASE", "SUB")).toBe(403);
    expect(await prisma.masterOption.count({ where: { code: { startsWith: code } } })).toBe(0);
  });

  it("is open to the lab admin", async () => {
    expect(await add("ADMIN", "SUB")).toBe(201);
  });

  it("leaves the other lists as they were", async () => {
    expect(await add("PREPARATOR", "PIT")).toBe(201);
  });
});
