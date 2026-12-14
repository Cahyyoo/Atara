// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";

import { en } from "@/core/i18n/test-messages";
import { ASSAY_FIELDS } from "@/modules/lab/lib/records/assay";
import { RESULT_KEYS } from "@/modules/lab/lib/records/overwrite";
import { LabRecordDialog } from "@/modules/lab/components/database/lab-record-dialog";
import { ResultsPage } from "@/modules/lab/components/assay/results-page";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

/** A sample in REPORT on screen: its results are shown, and not to be changed. */

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/core/components/ui/toast", () => ({ toast }));

/** The list, reduced to a button that opens the entry screen on `ticked`. */
const list = vi.hoisted(() => ({ ticked: [] as unknown[] }));
vi.mock("@/modules/lab/components/shared/lab-records-table", () => ({
  LabRecordsTable: ({ onEnterResults }: { onEnterResults: (rows: unknown[]) => void }) => (
    <button onClick={() => onEnterResults(list.ticked)}>open</button>
  ),
}));
vi.mock("@/modules/lab/components/assay/results-entry", () => ({
  ResultsEntry: ({ records }: { records: { id: string }[] }) => <p>editing {records.map((row) => row.id).join(",")}</p>,
}));

const record = (id: string, stage: string) =>
  ({
    ...Object.fromEntries(RESULT_KEYS.map((key) => [key, null])),
    id,
    labCode: `SPR.QLAB.${id}`,
    sampleIdent: `MOL/${id}`,
    parentId: null,
    controlIdent: null,
    subCode: null,
    ni: 1.5,
    measurementFinished: "2026-01-02T03:04:05.000Z",
    remarks: null,
    wp: null,
    w0: null,
    wd: null,
    sample: { id, sampleCode: id, status: "COMPLETED", currentStage: { id: stage, key: stage, name: stage, sequenceOrder: 5 } },
  }) as unknown as LabRecordListItemDTO;

afterEach(() => {
  cleanup();
  toast.mockClear();
  vi.unstubAllGlobals();
});

const wrap = (children: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Makassar">
    {children}
  </NextIntlClientProvider>
);

describe("the record dialog", () => {
  it("disables a reported sample's results and leaves them out of the save", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.body) sent.push(JSON.parse(String(init.body)));
        return { ok: true, json: async () => ({ success: true, data: [] }) };
      })
    );
    const user = userEvent.setup({ delay: null });
    render(wrap(<LabRecordDialog record={record("A", "REPORT")} onClose={() => {}} onSaved={() => {}} />));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(en.database.dialog.locked)).toBeTruthy();
    for (const field of ASSAY_FIELDS) expect((document.getElementById(`assay-${field.key}`) as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById("assay-measurementFinished") as HTMLInputElement).disabled).toBe(true);

    await user.type(within(dialog).getByLabelText(en.database.dialog.remarks), "seen");
    await user.click(within(dialog).getByRole("button", { name: en.database.dialog.save }));
    expect(sent.at(-1)).toMatchObject({ remarks: "seen" });
    for (const key of RESULT_KEYS) expect(sent.at(-1)).not.toHaveProperty(key);
  });

  it("makes the whole form read-only in FINAL REPORT", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })));
    render(wrap(<LabRecordDialog record={record("C", "FINAL_REPORT")} onClose={() => {}} onSaved={() => {}} />));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(en.database.dialog.finalized)).toBeTruthy();
    // Disabled by the fieldset around them, the way a browser reads it.
    expect(within(dialog).getByLabelText(en.database.dialog.remarks).matches(":disabled")).toBe(true);
    expect(document.getElementById("mc-wp")!.matches(":disabled")).toBe(true);
    expect(document.getElementById("assay-ni")!.matches(":disabled")).toBe(true);
    expect((within(dialog).getByRole("button", { name: en.database.dialog.save }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("leaves one still in ANALISA open", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })));
    render(wrap(<LabRecordDialog record={record("B", "ANALYSIS")} onClose={() => {}} onSaved={() => {}} />));
    await screen.findByRole("dialog");
    expect((document.getElementById("assay-ni") as HTMLInputElement).disabled).toBe(false);
  });
});

describe("entering results", () => {
  it("opens the rows that are not reported, and says how many were left out", async () => {
    list.ticked = [record("A", "REPORT"), record("B", "ANALYSIS")];
    render(wrap(<ResultsPage />));
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(await screen.findByText("editing B")).toBeTruthy();
    expect(toast).toHaveBeenCalledWith(en.assay.selection.reported.replace("{count}", "1"));
  });

  it("leaves a FINAL REPORT sample's rows closed too", async () => {
    list.ticked = [record("A", "FINAL_REPORT"), record("B", "ANALYSIS")];
    render(wrap(<ResultsPage />));
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(await screen.findByText("editing B")).toBeTruthy();
  });

  it("stays on the list when every row is", async () => {
    list.ticked = [record("A", "REPORT")];
    render(wrap(<ResultsPage />));
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(screen.queryByText(/^editing/)).toBeNull();
    expect(toast).toHaveBeenCalledTimes(1);
  });
});
