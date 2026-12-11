// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  LIVE_CHECK_MS,
  LIVE_RELOAD_MS,
  useLiveData,
  useLiveQuery,
  type LiveOptions,
} from "@/modules/lab/hooks/use-live-data";

/** The server's side of it: the version it would answer, and the rows. */
let version = "1";
let rows = "first";
let fail = false;
let asked: string[] = [];

beforeEach(() => {
  version = "1";
  rows = "first";
  fail = false;
  asked = [];
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url);
      if (url.endsWith("/api/lab-changes")) return { json: async () => ({ success: true, data: { version } }) };
      if (fail) throw new Error("offline");
      return { json: async () => ({ success: true, data: rows }) };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function Page({ reload, ...options }: { reload: () => void } & LiveOptions) {
  useLiveData(reload, options);
  return null;
}

describe("useLiveData", () => {
  it("reloads when the data has changed, and not while it has not", async () => {
    const reload = vi.fn();
    render(<Page reload={reload} />);
    await pass(LIVE_CHECK_MS * 4);
    expect(reload).not.toHaveBeenCalled();

    version = "2";
    await pass(LIVE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    await pass(LIVE_CHECK_MS * 4);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("notices a change between the server's render and the first check", async () => {
    const reload = vi.fn();
    version = "2";
    render(<Page reload={reload} initialVersion="1" />);
    await pass(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads no more often than it may, however fast the changes come", async () => {
    const reload = vi.fn();
    render(<Page reload={reload} />);
    await pass(0);
    for (let second = 0; second < 60; second++) {
      version = String(second + 10);
      await pass(1_000);
    }
    expect(reload.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(reload.mock.calls.length).toBeLessThanOrEqual(60_000 / LIVE_RELOAD_MS + 1);
  });

  it("waits while rows are ticked, then catches up", async () => {
    const reload = vi.fn();
    const { rerender } = render(<Page reload={reload} hold />);
    await pass(0);
    version = "2";
    await pass(LIVE_CHECK_MS * 3);
    expect(reload).not.toHaveBeenCalled();
    rerender(<Page reload={reload} hold={false} />);
    await pass(LIVE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits while a dialog is open", async () => {
    const reload = vi.fn();
    render(<Page reload={reload} />);
    await pass(0);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    version = "2";
    await pass(LIVE_CHECK_MS * 3);
    expect(reload).not.toHaveBeenCalled();
    dialog.remove();
    await pass(LIVE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while the tab is hidden", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    render(<Page reload={() => {}} />);
    await pass(0);
    asked = [];
    await pass(LIVE_CHECK_MS * 5);
    expect(asked).toEqual([]);
    hidden.mockRestore();
  });
});

function Table({ url, apply }: { url: string; apply: (data: string) => void }) {
  useLiveQuery<string>(url, apply);
  return null;
}

describe("useLiveQuery", () => {
  it("hands on the new rows, and keeps quiet when they cannot be had", async () => {
    const apply = vi.fn();
    render(<Table url="/api/rows" apply={apply} />);
    await pass(0);
    expect(asked).not.toContain("/api/rows");

    rows = "second";
    version = "2";
    await pass(LIVE_CHECK_MS);
    expect(apply).toHaveBeenCalledWith("second");

    fail = true;
    version = "3";
    await pass(LIVE_RELOAD_MS * 2);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("drops an answer to a question since changed", async () => {
    let answer!: () => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/api/lab-changes")) return { json: async () => ({ success: true, data: { version } }) };
        await new Promise<void>((resolve) => (answer = resolve));
        return { json: async () => ({ success: true, data: "late" }) };
      })
    );
    const apply = vi.fn();
    const { rerender } = render(<Table url="/api/rows?page=1" apply={apply} />);
    await pass(0);
    version = "2";
    await pass(LIVE_CHECK_MS);
    rerender(<Table url="/api/rows?page=2" apply={apply} />);
    answer();
    await pass(0);
    expect(apply).not.toHaveBeenCalled();
  });
});
