// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";

import { en } from "@/core/i18n/test-messages";
import { ResultsEntry } from "@/modules/lab/components/assay/results-entry";
import { entryRows } from "@/modules/lab/components/assay/entry-rows";
import { BARGING_SUB_CODES } from "@/modules/lab/lib/samples/barging-subs";
import { resetPersistedColumns } from "@/core/hooks/use-persisted-columns";
import { ASSAY_FIELDS } from "@/modules/lab/lib/records/assay";
import type { LabRecordListItemDTO } from "@/modules/lab/types";

function record(n: number, extra: Record<string, unknown> = {}) {
  return {
    ...Object.fromEntries(ASSAY_FIELDS.map((field) => [field.key, null])),
    id: `r${n}`,
    labCode: `SPR.QLAB.20260918.00${n}`,
    sampleIdent: null,
    shiftDate: "2026-09-18",
    remarks: null,
    measurementMethod: null,
    solutionId: null,
    measurementFinished: null,
    sample: { id: `s${n}`, sampleCode: `NKL-2026-0000${n}`, status: "PENDING", currentStage: null },
    ...extra,
  } as unknown as LabRecordListItemDTO;
}

// The second one carries a value in a column the grid does not show. Solution
// ID rather than Zn: Zn is an assay column, and those are all on screen now.
const RECORDS = [record(1), record(2, { solutionId: "866" })];

let saves: { records: Record<string, unknown>[] }[] = [];
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  saves = [];
  window.localStorage.clear();
  resetPersistedColumns();
  fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
    saves.push(JSON.parse(String(init?.body)));
    return { ok: true, json: async () => ({ success: true, data: { updated: 1, submitted: 1 } }) };
  });
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(onDone = vi.fn(), records = RECORDS) {
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Makassar" onError={() => {}}>
      <ResultsEntry records={records} onDone={onDone} />
    </NextIntlClientProvider>
  );
  return onDone;
}

const cell = (sample: string, field: string) =>
  screen.getByRole("textbox", { name: `${sample} ${field}` }) as HTMLInputElement;

describe("typing results for the ticked samples", () => {
  it("shows only the samples it was handed, and loads nothing", () => {
    show();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getAllByRole("region")).toHaveLength(RECORDS.length);
  });

  it("gives a few samples a form, with every assay box on screen at once", () => {
    /**
     * Eighteen columns in a row is right for twenty samples and wrong for
     * one: a single row stretched across two screens' width while the page
     * below it sat empty, so filling in one result meant scrolling back and
     * forth past everything already typed.
     *
     * The instrument's text columns and the remarks box stay off, so the
     * text boxes here are the assay fields exactly. Measurement Finished is
     * on, and is a date-time box rather than a text one.
     */
    show();

    expect(screen.queryByRole("table")).toBeNull();
    const first = screen.getAllByRole("region")[0];
    expect(within(first).getAllByRole("textbox")).toHaveLength(ASSAY_FIELDS.length);
    expect(within(first).getByLabelText("NKL-2026-00001 Measurement Finished")).toBeTruthy();
  });

  it("takes one date cell pasted from Excel into Measurement Finished, and saves it", async () => {
    // The browser's own date-time box takes no text, so this used to land nowhere.
    const user = userEvent.setup({ delay: null });
    show();

    const box = screen.getByLabelText("NKL-2026-00001 Measurement Finished") as HTMLInputElement;
    fireEvent.paste(box, { clipboardData: { getData: () => "11/2/2026 11:16\r\n" } });
    expect(box.value).toBe("2026-11-02T11:16");

    await user.click(screen.getByRole("button", { name: /Save 1 row/ }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].records[0]).toMatchObject({ id: "r1", measurementFinished: "2026-11-02T03:16:00.000Z" });
  });

  it("gives many samples the grid, where a column can be read down", () => {
    // The sideways scroll earns itself once there are rows to compare.
    show(vi.fn(), [record(1), record(2), record(3), record(4)]);

    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(5);
  });

  it("keeps Enter stepping to the same field in the next sample", () => {
    // The form reuses the grid's cell ids for this: a card is a row as far
    // as moving between them is concerned, so typing Ni for three samples
    // is still number, Enter, number, Enter.
    show();

    const first = cell("NKL-2026-00001", "Ni");
    const second = cell("NKL-2026-00002", "Ni");
    expect(first.id).not.toBe(second.id);
    expect(second.id).toBe(first.id.replace(/-0-/, "-1-"));
  });
  it("takes a comma as the decimal mark and saves with Ctrl+S", async () => {
    const user = userEvent.setup({ delay: null });
    show();

    await user.type(cell("NKL-2026-00001", "Ni"), "1,86");
    expect(screen.getByText("1 row(s) changed")).toBeTruthy();
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].records).toHaveLength(1);
    expect(saves[0].records[0]).toMatchObject({ id: "r1", ni: 1.86 });
  });

  it("keeps a hidden column's value when saving", async () => {
    // Solution ID is not on screen, and saving a row must not blank it.
    // Anything the grid does not show, it is holding rather than editing.
    const user = userEvent.setup({ delay: null });
    show();

    await user.type(cell("NKL-2026-00002", "Ni"), "2");
    await user.click(screen.getByRole("button", { name: /Save 1 row/ }));

    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].records[0]).toMatchObject({ id: "r2", ni: 2, solutionId: "866" });
  });

  it("marks an impossible value and will not save it", async () => {
    const user = userEvent.setup({ delay: null });
    show();

    const ni = cell("NKL-2026-00001", "Ni");
    await user.type(ni, "120");
    expect(ni.getAttribute("aria-invalid")).toBe("true");

    await user.click(screen.getByRole("button", { name: /Save 1 row/ }));
    expect(saves).toHaveLength(0);
    expect(document.activeElement).toBe(ni);
  });

  it("takes a result below the detection limit, and sends it with its <", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), [record(1, { co: 0.01, belowLimit: ["co"] }), record(2)]);

    expect(cell("NKL-2026-00001", "Co").value).toBe("<0.01");
    const ni = cell("NKL-2026-00001", "Ni");
    await user.type(ni, "<0,02");
    expect(ni.getAttribute("aria-invalid")).not.toBe("true");
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].records[0]).toMatchObject({ id: "r1", ni: "<0.02", co: "<0.01" });
  });

  it("will not save a BLANK whose Ni is over 0.5", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), [record(1, { sampleIdent: "MOL/LIM/BLANK/1" }), record(2)]);

    const ni = cell("NKL-2026-00001", "Ni");
    await user.type(ni, "0,6");
    expect(ni.getAttribute("aria-invalid")).toBe("true");
    await user.click(screen.getByRole("button", { name: /Save 1 row/ }));
    expect(saves).toHaveLength(0);

    await user.clear(ni);
    await user.type(ni, "0.5");
    expect(ni.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("moves down with Enter, up with Shift+Enter, and undoes a cell with Esc", async () => {
    const user = userEvent.setup({ delay: null });
    show();

    const first = cell("NKL-2026-00001", "Fe");
    await user.click(first);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(cell("NKL-2026-00002", "Fe"));
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(document.activeElement).toBe(first);

    await user.type(first, "5");
    await user.keyboard("{Escape}");
    expect(first.value).toBe("");
  });
});

describe("going back to the list", () => {
  it("goes straight back when there is nothing to lose", async () => {
    const user = userEvent.setup({ delay: null });
    const onDone = show();
    await user.click(screen.getByRole("button", { name: en.assay.selection.back }));
    expect(onDone).toHaveBeenCalledWith(false);
  });

  it("asks first when there are unsaved edits", async () => {
    const user = userEvent.setup({ delay: null });
    const onDone = show();
    await user.type(cell("NKL-2026-00001", "Ni"), "1.5");
    await user.click(screen.getByRole("button", { name: en.assay.selection.back }));

    const dialog = await screen.findByRole("dialog");
    expect(onDone).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: en.assay.unsaved.discard }));
    expect(onDone).toHaveBeenCalledWith(false);
    expect(saves).toHaveLength(0);
  });

  it("can save first, and says the list has changed", async () => {
    const user = userEvent.setup({ delay: null });
    const onDone = show();
    await user.type(cell("NKL-2026-00001", "Ni"), "1.5");
    await user.click(screen.getByRole("button", { name: en.assay.selection.back }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: en.assay.unsaved.save }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(saves).toHaveLength(1);
  });
});

describe("replacing a result that is already there", () => {
  const HELD = [record(1, { ni: 1.2, sampleIdent: "MOL/LIM/S2/PA4/B489/1.1/25" })];

  it("asks before saving, and sends the replacement only once told to", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), HELD);

    await user.clear(cell("NKL-2026-00001", "Ni"));
    await user.type(cell("NKL-2026-00001", "Ni"), "1.35");
    await user.keyboard("{Control>}s{/Control}");

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1.2 → 1.35/)).toBeTruthy();
    expect(saves).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: en.assay.overwrite.confirm }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ records: [{ id: "r1", ni: 1.35 }], overwrite: true });
  });

  it("can put the earlier value back instead", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), HELD);

    await user.clear(cell("NKL-2026-00001", "Ni"));
    await user.type(cell("NKL-2026-00001", "Ni"), "1.35");
    await user.keyboard("{Control>}s{/Control}");
    await user.click(await screen.findByRole("button", { name: en.assay.overwrite.keepOld }));

    expect(cell("NKL-2026-00001", "Ni").value).toBe("1.2");
    expect(saves).toHaveLength(0);
  });

  it("saves a first result without asking", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), HELD);

    await user.type(cell("NKL-2026-00001", "Fe"), "20");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ overwrite: false });
  });
});

describe("results identical to a stored sample's", () => {
  it("refuses, naming the sample, with nothing to confirm", async () => {
    // The server finds the look-alike: the first save is answered 409.
    fetchSpy.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
      saves.push(JSON.parse(String(init?.body)));
      return {
        ok: false,
        json: async () => ({
          success: false,
          error: "Results cannot be the same as another row's or another sample's.",
          code: "duplicate-blocked",
          details: { duplicates: [{ id: "r1", samples: ["MOL/B7/1"] }] },
        }),
      };
    });
    const user = userEvent.setup({ delay: null });
    show();

    await user.type(cell("NKL-2026-00001", "Ni"), "1,86");
    await user.keyboard("{Control>}s{/Control}");
    const dialog = await screen.findByRole("dialog", { name: en.assay.paste.blockedTitle });
    expect(within(dialog).getByText(/same results as stored sample MOL\/B7\/1/)).toBeTruthy();
    expect("duplicates" in saves[0]).toBe(false);

    await user.click(within(dialog).getByRole("button", { name: en.assay.paste.blockedClose }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves).toHaveLength(1);
  });
});

/** A barging sample as the list hands it over: a title and its nine sub-samples. */
function barging(n: number) {
  const sample = { id: `s${n}`, sampleCode: `NKL-2026-0000${n}`, status: "PENDING", currentStage: null };
  const subs = BARGING_SUB_CODES.map((subCode, index) =>
    record(n, {
      id: `r${n}-${index}`,
      parentId: `r${n}`,
      subCode,
      sample,
      sampleIdent: `MOL BG/A4/${n} (${subCode})`,
    })
  );
  return record(n, { parentId: null, subCode: null, sample, sampleIdent: `MOL BG/A4/${n}`, subs });
}

describe("a barging sample", () => {
  const TITLE = "NKL-2026-00001";

  it("is filled in on its nine sub-samples, each once, and never on itself", () => {
    const title = barging(1);
    const rows = entryRows([title, title.subs![3], record(2)]);
    expect(rows.map((row) => row.subCode ?? row.id)).toEqual([...BARGING_SUB_CODES, "r2"]);
  });

  it("stands above them as a title with its headings, without boxes", () => {
    show(vi.fn(), entryRows([barging(1)]));
    const grid = screen.getByRole("table");
    expect(within(grid).getByText("MOL BG/A4/1")).toBeTruthy();
    for (const group of ["Sample DEFAULT", "Sample ORI", "Sample MC"]) expect(within(grid).getByText(group)).toBeTruthy();
    expect(within(grid).getAllByRole("textbox", { name: / Ni$/ })).toHaveLength(9);
  });

  it("takes a pasted block on the rows it was pasted on, past the headings", () => {
    show(vi.fn(), entryRows([barging(1)]));
    const block = BARGING_SUB_CODES.map((_, index) => `${index + 1}`).join("\n");
    fireEvent.paste(cell(`${TITLE} (1)`, "Ni"), { clipboardData: { getData: () => block } });
    expect(BARGING_SUB_CODES.map((code) => cell(`${TITLE} (${code})`, "Ni").value)).toEqual(block.split("\n"));
  });

  it("takes the instrument's sheet with its Sample IDs, each row on the sub-sample it names", () => {
    show(vi.fn(), entryRows([barging(1)]));
    const sheet = ["MC", "MC", "MC", "ORI", "ORI", "ORI", "Default", "Default", "Default"]
      .map((kind, index) => `MOL BG/A4/1 (${kind})\t9/11/2026 14:0${index}\t1.1${index}\t43.81`)
      .join("\n");
    fireEvent.paste(cell(`${TITLE} (1)`, "Ni"), { clipboardData: { getData: () => sheet } });
    expect(BARGING_SUB_CODES.map((code) => cell(`${TITLE} (${code})`, "Ni").value)).toEqual(
      ["1.16", "1.17", "1.18", "1.13", "1.14", "1.15", "1.10", "1.11", "1.12"]
    );
    expect(cell(`${TITLE} (ORI-1)`, "Fe").value).toBe("43.81");
  });

  it("puts the sheet's rows with no bracket on its default sub-samples, (1) to (3)", () => {
    show(vi.fn(), entryRows([barging(1)]));
    const sheet = ["", "", "", " (ORI)"]
      .map((kind, index) => `MOL BG/A4/1${kind}\t9/11/2026 14:0${index}\t1.2${index}`)
      .join("\n");
    fireEvent.paste(cell(`${TITLE} (1)`, "Ni"), { clipboardData: { getData: () => sheet } });
    expect(["1", "2", "3", "ORI-1"].map((code) => cell(`${TITLE} (${code})`, "Ni").value)).toEqual(["1.20", "1.21", "1.22", "1.23"]);
  });

  it("cannot be saved with two alike: the refusal offers no way past it", async () => {
    fetchSpy.mockImplementationOnce(async () => ({
      ok: false,
      json: async () => ({
        success: false,
        error: "refused",
        code: "duplicate-blocked",
        details: { duplicates: [{ id: "r1-0", lines: ["r1-1"] }, { id: "r1-1", lines: ["r1-0"] }] },
      }),
    }));
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), entryRows([barging(1)]));
    await user.type(cell(`${TITLE} (1)`, "Ni"), "1.5");
    await user.keyboard("{Control>}s{/Control}");

    const dialog = await screen.findByRole("dialog", { name: en.assay.paste.blockedTitle });
    expect(within(dialog).getByText(/MOL BG\/A4\/1 \(2\)/)).toBeTruthy();
    // Nothing to confirm: closing it is the only way out.
    expect(within(dialog).getAllByRole("button").map((button) => button.textContent)).toEqual([en.assay.paste.blockedClose, "Close"]);
    await user.click(within(dialog).getByRole("button", { name: en.assay.paste.blockedClose }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the preview of what is being filled in", () => {
  const preview = () => screen.getByRole("group", { name: en.assay.preview.label });

  it("names the sample, heading and number the cursor is in", () => {
    show(vi.fn(), entryRows([barging(1)]));
    act(() => cell("NKL-2026-00001 (ORI-2)", "Fe").focus());
    expect(within(preview()).getByText("NKL-2026-00001 › Sample ORI › ORI-2")).toBeTruthy();
    expect(preview().textContent).toContain("Row 5 of 9");
  });

  it("shows which sub-samples are done, and goes to the one clicked", async () => {
    const user = userEvent.setup({ delay: null });
    show(vi.fn(), entryRows([barging(1)]));
    await user.type(cell("NKL-2026-00001 (1)", "Ni"), "1.5");
    expect(preview().textContent).toContain("1 filled in");
    expect(within(preview()).getByRole("button", { name: "1, filled in, not saved" })).toBeTruthy();

    await user.click(within(preview()).getByRole("button", { name: /^MC-3/ }));
    expect(document.activeElement).toBe(cell("NKL-2026-00001 (MC-3)", "Ni"));
    expect(within(preview()).getByText(/Sample MC › MC-3/)).toBeTruthy();
  });

  it("follows an ordinary sample too", () => {
    show();
    act(() => cell("NKL-2026-00002", "Ni").focus());
    expect(within(preview()).getByText("NKL-2026-00002")).toBeTruthy();
    expect(preview().textContent).toContain("Row 2 of 2");
  });
});

describe("Excel's clipboard in the grid", () => {
  const FOUR = [record(1), record(2), record(3), record(4)];
  const name = (n: number) => `NKL-2026-0000${n}`;
  const paste = (box: HTMLElement, text: string) => fireEvent.paste(box, { clipboardData: { getData: () => text } });

  it("lays a copied block down from the box it lands in, across and down", () => {
    show(vi.fn(), FOUR);
    paste(cell(name(1), "Ni"), "1.1\t2.2\n3.3\t4.4");

    expect(cell(name(1), "Ni").value).toBe("1.1");
    expect(cell(name(1), "Fe").value).toBe("2.2");
    expect(cell(name(2), "Ni").value).toBe("3.3");
    expect(cell(name(2), "Fe").value).toBe("4.4");
    // Nothing went to the server: it is checked on screen like anything typed.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("matches a block by its header, and shows a column it filled that was hidden", () => {
    show(vi.fn(), FOUR);
    expect(screen.queryByRole("textbox", { name: `${name(1)} Solution ID` })).toBeNull();

    paste(cell(name(1), "Fe"), "Solution ID\tNi\nA-17\t1.5");
    expect(cell(name(1), "Ni").value).toBe("1.5");
    expect(cell(name(1), "Solution ID").value).toBe("A-17");
  });

  it("leaves out rows past the ticked samples, and says how many", () => {
    show(vi.fn(), FOUR);
    paste(cell(name(3), "Ni"), "1\n2\n3\n4");
    expect(cell(name(4), "Ni").value).toBe("2");
    expect(screen.getByRole("status").textContent).toContain("2 rows");
  });

  it("copies a dragged block out as Excel's rows and columns, and Delete empties it", () => {
    show(vi.fn(), FOUR);
    paste(cell(name(1), "Ni"), "1.1\t2.2\n3.3\t4.4");

    fireEvent.mouseDown(cell(name(1), "Ni"), { button: 0 });
    fireEvent.mouseOver(cell(name(2), "Fe"));
    fireEvent.mouseUp(window);
    expect(cell(name(2), "Fe").hasAttribute("data-selected")).toBe(true);

    const setData = vi.fn();
    fireEvent.copy(cell(name(1), "Ni"), { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith("text/plain", "1.1\t2.2\n3.3\t4.4");

    fireEvent.keyDown(cell(name(1), "Ni"), { key: "Delete" });
    expect(cell(name(1), "Ni").value).toBe("");
    expect(cell(name(2), "Fe").value).toBe("");
  });

  it("fills a selected block with one copied value", () => {
    show(vi.fn(), FOUR);
    fireEvent.mouseDown(cell(name(1), "Ni"), { button: 0 });
    fireEvent.mouseOver(cell(name(3), "Ni"));
    fireEvent.mouseUp(window);

    paste(cell(name(1), "Ni"), "0.5");
    expect([1, 2, 3].map((n) => cell(name(n), "Ni").value)).toEqual(["0.5", "0.5", "0.5"]);
    expect(cell(name(4), "Ni").value).toBe("");
  });

  it("moves left and right between boxes as a spreadsheet does", () => {
    show(vi.fn(), FOUR);
    const ni = cell(name(1), "Ni");
    ni.focus();
    fireEvent.keyDown(ni, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cell(name(1), "Fe"));
    fireEvent.keyDown(cell(name(1), "Fe"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(ni);
  });
});
