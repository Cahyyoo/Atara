import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/core/lib/prisma";

/**
 * Passwords an administrator types: a new account's, and a new one for
 * somebody who forgot theirs. Nobody is made to replace it afterwards.
 * Against the real database; skipped when there is none.
 */

const session = { userId: "", name: "Admin", email: "", role: "ADMIN" as const, department: "LAB" as const, sessionId: "" };
vi.mock("@/core/lib/http/api-auth", () => ({
  requireCapability: vi.fn(async () => session),
  requireSession: vi.fn(async () => session),
}));

const { POST: createUser } = await import("@/app/api/(system)/users/route");
const { PATCH: updateUser } = await import("@/app/api/(system)/users/[id]/route");
const { POST: setPassword } = await import("@/app/api/(system)/users/[id]/reset-password/route");
const { POST: changePassword } = await import("@/app/api/(core)/auth/password/route");

function json(url: string, method: string, body?: unknown) {
  if (body === undefined) return new NextRequest(`http://localhost${url}`, { method });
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
  console.warn("[admin-set-password-routes] skipped: no database reachable");
}

describe.skipIf(!reachable)("passwords an administrator sets", () => {
  const tag = `sp${Date.now().toString(36)}`;
  const created: string[] = [];

  beforeAll(async () => {
    const admin = await prisma.user.create({
      data: { name: "Admin", email: `${tag}-admin@test.invalid`, password: await bcrypt.hash("Admin123!", 4), role: "ADMIN", department: "LAB" as const },
    });
    created.push(admin.id);
    const own = await prisma.userSession.create({ data: { userId: admin.id, client: "WEB" } });
    Object.assign(session, { userId: admin.id, email: admin.email, sessionId: own.id });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: created } } });
  });

  it("creates an account with the password the administrator typed", async () => {
    const response = await createUser(
      json("/api/users", "POST", {
        name: "New person",
        email: `${tag}-new@test.invalid`,
        role: "PREPARATOR",
        department: "LAB" as const,
        password: "Typed1234!",
      })
    );
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain("Typed1234!");
    expect(text).not.toContain("$2");
    const body = JSON.parse(text);
    created.push(body.data.id);

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: body.data.id } });
    expect(await bcrypt.compare("Typed1234!", stored.password)).toBe(true);
  });

  it("refuses a new account without a password, or with a short one", async () => {
    for (const password of [undefined, "short"]) {
      const response = await createUser(
        json("/api/users", "POST", {
          name: "No password",
          email: `${tag}-none@test.invalid`,
          role: "PREPARATOR",
          department: "LAB" as const,
          password,
        })
      );
      expect(response.status).toBe(422);
    }
    expect(await prisma.user.count({ where: { email: `${tag}-none@test.invalid` } })).toBe(0);
  });

  it("sets a forgotten password, unlocks the account and signs every device out", async () => {
    const other = await prisma.user.create({
      data: {
        name: "Other",
        email: `${tag}-other@test.invalid`,
        password: await bcrypt.hash("Mine1234!", 4),
        role: "PREPARATOR",
        department: "LAB" as const,
        failedLoginAttempts: 5,
        lockedUntil: new Date(Date.now() + 60_000),
      },
    });
    created.push(other.id);
    const device = await prisma.userSession.create({ data: { userId: other.id, client: "MOBILE" } });

    // Editing the account cannot set a password.
    await updateUser(json(`/api/users/${other.id}`, "PATCH", { name: "Other", password: "Typed1234!" }), {
      params: Promise.resolve({ id: other.id }),
    });
    expect(await bcrypt.compare("Mine1234!", (await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).password)).toBe(true);

    const short = await setPassword(json(`/api/users/${other.id}/reset-password`, "POST", { password: "short" }), {
      params: Promise.resolve({ id: other.id }),
    });
    expect(short.status).toBe(422);

    const response = await setPassword(json(`/api/users/${other.id}/reset-password`, "POST", { password: "NewOne1234!" }), {
      params: Promise.resolve({ id: other.id }),
    });
    expect(response.status).toBe(200);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: other.id } });
    expect(await bcrypt.compare("NewOne1234!", after.password)).toBe(true);
    expect(after).toMatchObject({ failedLoginAttempts: 0, lockedUntil: null });
    expect((await prisma.userSession.findUniqueOrThrow({ where: { id: device.id } })).endedReason).toBe("ADMIN_ENDED");
  });

  it("does not set an administrator's own password this way", async () => {
    const response = await setPassword(
      json(`/api/users/${session.userId}/reset-password`, "POST", { password: "NewOne1234!" }),
      { params: Promise.resolve({ id: session.userId }) }
    );
    expect(response.status).toBe(400);
  });

  it("lets the person change it themselves with the current password", async () => {
    const person = await prisma.user.create({
      data: {
        name: "Person",
        email: `${tag}-person@test.invalid`,
        password: await bcrypt.hash("Given1234!", 4),
        role: "PREPARATOR",
        department: "LAB" as const,
      },
    });
    created.push(person.id);
    const own = await prisma.userSession.create({ data: { userId: person.id, client: "WEB" } });
    Object.assign(session, { userId: person.id, email: person.email, sessionId: own.id });

    const wrong = await changePassword(json("/api/auth/password", "POST", { currentPassword: "nope", newPassword: "MyOwn1234!" }));
    expect(wrong.status).toBe(400);

    const right = await changePassword(
      json("/api/auth/password", "POST", { currentPassword: "Given1234!", newPassword: "MyOwn1234!" })
    );
    expect(right.status).toBe(200);
    expect(await bcrypt.compare("MyOwn1234!", (await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).password)).toBe(true);
  });
});
