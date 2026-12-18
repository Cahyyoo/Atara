import { describe, expect, it } from "vitest";
import { createUserSchema, setUserPasswordSchema, updateUserSchema } from "@/modules/system/validation";

describe("createUserSchema", () => {
  const base = { name: "QA Tester", email: "qa@atara.local", password: "12345678" };

  it("needs the password the administrator typed, at least eight characters", () => {
    expect(createUserSchema.parse(base).password).toBe("12345678");
    expect(createUserSchema.safeParse({ ...base, password: undefined }).success).toBe(false);
    expect(createUserSchema.safeParse({ ...base, password: "1234567" }).success).toBe(false);
  });

  it("defaults new accounts to preparator", () => {
    expect(createUserSchema.parse(base).role).toBe("PREPARATOR");
  });

  it("rejects a malformed email", () => {
    expect(createUserSchema.safeParse({ ...base, email: "nope" }).success).toBe(false);
  });
});

describe("updateUserSchema", () => {
  it("drops a password: an administrator only resets to the default", () => {
    expect(updateUserSchema.parse({ name: "A", password: "12345678" })).not.toHaveProperty("password");
  });
});

describe("setUserPasswordSchema", () => {
  it("requires at least eight characters", () => {
    expect(setUserPasswordSchema.safeParse({ password: "1234567" }).success).toBe(false);
    expect(setUserPasswordSchema.safeParse({ password: "12345678" }).success).toBe(true);
    expect(setUserPasswordSchema.safeParse({}).success).toBe(false);
  });
});
