// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";

import { en } from "@/core/i18n/test-messages";
import { LabRecordDialog } from "@/modules/lab/components/database/lab-record-dialog";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

vi.mock("@/core/components/ui/toast", () => ({ toast: vi.fn() }));

/**
 * The moisture-content weighing in the record dialog: shown, never edited. The
 * preparator enters it from the mobile app.
 */

const RECORD = {
  id: "r1",
  labCode: "SPR.QLAB.1",
  sampleIdent: "MOL/B78/779.1",
  parentId: null,
  placeId: null,
  rockTypeId: null,
  nonProdId: null,
  pitId: null,
  sirId: null,
  bargingNo: null,
  sequenceNo: null,
  sampleNo: null,
  sackCount: null,
  measurementMethod: null,
  solutionId: null,
  measurementFinished: null,
  xrayInstrument: null,
  remarks: null,
  wp: 579,
  w0: 2810,
  wd: 1922,
  ni: null, fe: null, co: null, sio2: null, mgo: null, cao: null, al2o3: null, cr: null, fe2o3: null,
  cr2o3: null, mno: null, na2o: null, p2o5: null, tio2: null, s: null, co2: null, zn: null, sum: null,
  sample: { id: "s1", sampleCode: "NKL-1", status: "PENDING", currentStage: null },
} as unknown as LabRecordListItemDTO;

let sent: { url: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.body) sent.push({ url, body: JSON.parse(String(init.body)) });
      const data = url.startsWith("/api/master-options") ? [] : { ...RECORD, ...(sent.at(-1)?.body ?? {}) };
      return { ok: true, json: async () => ({ success: true, data }) };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(children: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Makassar">
      {children}
    </NextIntlClientProvider>
  );
}

describe("the Tabel MC in the record dialog", () => {
  it("shows the weighing and its MC, read only", async () => {
    render(wrap(<LabRecordDialog record={RECORD} onClose={() => {}} onSaved={() => {}} />));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(en.database.mcSection)).toBeTruthy();
    expect(within(dialog).getByText("39.80")).toBeTruthy();
    expect(within(dialog).getByText(en.database.mcFromPhone)).toBeTruthy();
    for (const key of ["wp", "w0", "wd"] as const) {
      expect((within(dialog).getByLabelText(en.database[key]) as HTMLInputElement).readOnly).toBe(true);
    }
  });

  it("leaves the weighing out of what it saves", async () => {
    const user = userEvent.setup({ delay: null });
    render(wrap(<LabRecordDialog record={RECORD} onClose={() => {}} onSaved={() => {}} />));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: en.database.dialog.save }));
    const saved = sent.find((request) => request.url.includes("/api/lab-records/r1"))?.body ?? {};
    expect(saved).not.toHaveProperty("wp");
    expect(saved).not.toHaveProperty("w0");
    expect(saved).not.toHaveProperty("wd");
  });
});
