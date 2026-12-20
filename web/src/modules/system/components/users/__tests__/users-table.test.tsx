// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";

import { id as messages } from "@/core/i18n/test-messages";
import { UsersTable } from "@/modules/system/components/users/users-table";
import type { UserDTO } from "@/modules/system/types";

const BASE: Omit<UserDTO, "id" | "name" | "email"> = {
  role: "PREPARATOR",
  department: "LAB",
  isActive: true,
  lockedUntil: null,
  createdAt: "2026-08-02T00:00:00.000Z",
  _count: { faceEnrollments: 0 },
  totpRequestedAt: null,
  totpEnabledAt: null,
};

const USERS: UserDTO[] = [
  {
    ...BASE,
    id: "admin",
    name: "Main Admin",
    email: "admin@atara.local",
    role: "ADMIN",
    _count: { faceEnrollments: 5 },
    totpRequestedAt: "2026-09-01T00:00:00.000Z",
    totpEnabledAt: "2026-09-02T00:00:00.000Z",
  },
  { ...BASE, id: "op", name: "Field Preparator", email: "preparator@atara.local" },
  {
    ...BASE,
    id: "pending",
    name: "QA Pending",
    email: "qa@atara.local",
    isActive: false,
    totpRequestedAt: "2026-09-20T00:00:00.000Z",
  },
];

function renderTable() {
  return render(
    <NextIntlClientProvider locale="id" messages={messages} timeZone="Asia/Makassar">
      <UsersTable currentUserId="admin" manager={{ role: "ADMIN", department: "LAB" }} />
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/reset-password") && init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({ success: true, data: USERS[1] }),
        };
      }
      if (url === "/api/users/pending" && init?.method === "DELETE") {
        return {
          ok: false,
          json: async () => ({ success: false, error: "This account has work history; deactivate it instead.", code: "HAS_HISTORY" }),
        };
      }
      if (url.startsWith("/api/users/") && init?.method === "DELETE") {
        return { ok: true, json: async () => ({ success: true, data: { id: url.split("/").pop() } }) };
      }
      if (url === "/api/users" && init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({ success: true, data: { ...BASE, id: "new", name: "New Person", email: "new@atara.local" } }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: { users: USERS, pagination: { page: 1, pageSize: 50, total: USERS.length, totalPages: 1 } },
        }),
      };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function row(name: string) {
  const cell = await screen.findByText(name);
  return cell.closest("tr") as HTMLElement;
}

describe("UsersTable", () => {
  it("gives every row the same two actions, so they line up", async () => {
    renderTable();
    for (const user of USERS) {
      const buttons = within(await row(user.name)).getAllByRole("button");
      expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([
        "Ubah",
        `Aksi lain untuk ${user.name}`,
      ]);
    }
  });

  it("shows the email with the name instead of in a column of its own", async () => {
    renderTable();
    expect(within(await row("Field Preparator")).getByText("preparator@atara.local")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Email" })).toBeNull();
  });

  it("names the role instead of printing the enum", async () => {
    renderTable();
    expect(within(await row("Main Admin")).getByText("Admin Lab")).toBeTruthy();
    expect(within(await row("Field Preparator")).getByText("Preparator")).toBeTruthy();
    expect(screen.queryByText("ADMIN")).toBeNull();
  });

  it("shows each account's second factors", async () => {
    renderTable();
    const admin = within(await row("Main Admin"));
    expect(admin.getByText("Wajah")).toBeTruthy();
    expect(admin.getByText("Authenticator")).toBeTruthy();
    expect(within(await row("Field Preparator")).getByText("Kata sandi saja")).toBeTruthy();
    expect(within(await row("QA Pending")).getByText("Authenticator (menunggu)")).toBeTruthy();
  });

  it("offers re-enrolment and removal for an enrolled face", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Main Admin" }));

    expect(await screen.findByRole("menuitem", { name: "Daftar ulang" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Hapus data wajah" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Kelola Authenticator…" })).toBeTruthy();
  });

  it("offers only enrolment where there is no face to remove", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Field Preparator" }));

    expect(await screen.findByRole("menuitem", { name: "Daftarkan wajah" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Hapus data wajah" })).toBeNull();
  });

  it("opens the authenticator dialog from the menu", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Field Preparator" }));
    await user.click(await screen.findByRole("menuitem", { name: "Kelola Authenticator…" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Microsoft Authenticator")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Wajibkan Authenticator" })).toBeTruthy();
  });

  it("sets a new password the administrator types for somebody else", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Field Preparator" }));
    await user.click(await screen.findByRole("menuitem", { name: "Atur password baru" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Ketik password baru untuk Field Preparator/)).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Password"), "NewOne1234!");
    await user.type(within(dialog).getByLabelText("Ulangi password"), "NewOne1234!");
    await user.click(within(dialog).getByRole("button", { name: "Simpan password" }));

    expect(fetch).toHaveBeenCalledWith("/api/users/op/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "NewOne1234!" }),
    });
  });

  it("will not send a new password that was typed differently twice", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Field Preparator" }));
    await user.click(await screen.findByRole("menuitem", { name: "Atur password baru" }));

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Password"), "NewOne1234!");
    await user.type(within(dialog).getByLabelText("Ulangi password"), "NewOne9999!");
    await user.click(within(dialog).getByRole("button", { name: "Simpan password" }));

    expect(await within(dialog).findByText("Password tidak sama.")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalledWith("/api/users/op/reset-password", expect.anything());
  });

  it("does not offer it on one's own account", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Main Admin" }));
    await screen.findByRole("menuitem", { name: "Kelola Authenticator…" });
    expect(screen.queryByRole("menuitem", { name: "Atur password baru" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Hapus akun" })).toBeNull();
  });

  it("deletes another account after confirming, and drops its row", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk Field Preparator" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hapus akun" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Hapus akun Field Preparator/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Hapus akun" }));

    expect(fetch).toHaveBeenCalledWith("/api/users/op", { method: "DELETE" });
    await vi.waitFor(() => expect(screen.queryByText("Field Preparator")).toBeNull());
  });

  it("explains, in its own words, why an account with work history stays", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Aksi lain untuk QA Pending" }));
    await user.click(await screen.findByRole("menuitem", { name: "Hapus akun" }));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Hapus akun" }));

    expect(await within(dialog).findByText(/sudah punya riwayat kerja/)).toBeTruthy();
    expect(screen.getByText("QA Pending")).toBeTruthy();
  });
});

describe("Adding a user", () => {
  it("sends the password the administrator typed", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Tambah Pengguna" }));

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Nama"), "New Person");
    await user.type(within(dialog).getByLabelText("Email"), "new@atara.local");
    await user.type(within(dialog).getByLabelText("Password"), "Typed1234!");
    await user.type(within(dialog).getByLabelText("Ulangi password"), "Typed1234!");
    await user.click(within(dialog).getByRole("button", { name: "Buat Pengguna" }));

    const call = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/users" && init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ email: "new@atara.local", password: "Typed1234!" });
  });

  it("will not create an account with a short password", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Tambah Pengguna" }));

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Nama"), "New Person");
    await user.type(within(dialog).getByLabelText("Email"), "new@atara.local");
    await user.type(within(dialog).getByLabelText("Password"), "short");
    await user.type(within(dialog).getByLabelText("Ulangi password"), "short");
    // The browser's own minimum would stop the submit before the form does.
    (dialog.querySelector("form") as HTMLFormElement).noValidate = true;
    await user.click(within(dialog).getByRole("button", { name: "Buat Pengguna" }));

    expect(await within(dialog).findByText("Password minimal 8 karakter.")).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === "/api/users" && init?.method === "POST")).toBe(false);
  });
});
