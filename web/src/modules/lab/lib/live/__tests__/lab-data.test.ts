import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LabCache, labDataChanged, labDataVersion } from "@/modules/lab/lib/live/lab-data";

describe("LabCache", () => {
  it("answers from memory while nothing changes, and reads again after any change", async () => {
    const cache = new LabCache<number>(60_000);
    const read = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    expect(await cache.get("k", read)).toBe(1);
    expect(await cache.get("k", read)).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);

    labDataChanged();
    expect(await cache.get("k", read)).toBe(2);
    expect(await cache.get("k", read)).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not keep what was read while the data changed", async () => {
    const cache = new LabCache<string>(60_000);
    let finish!: (value: string) => void;
    const overtaken = cache.get("k", () => new Promise<string>((resolve) => (finish = resolve)));
    labDataChanged();
    // Asked for after the change: a read of its own, not the one running.
    expect(await cache.get("k", async () => "new")).toBe("new");
    finish("old");
    expect(await overtaken).toBe("old");
    expect(await cache.get("k", async () => "never")).toBe("new");
  });

  it("does not keep it either when nobody asked in between", async () => {
    const cache = new LabCache<string>(60_000);
    let finish!: (value: string) => void;
    const overtaken = cache.get("k", () => new Promise<string>((resolve) => (finish = resolve)));
    labDataChanged();
    finish("old");
    await overtaken;
    expect(await cache.get("k", async () => "new")).toBe("new");
  });

  it("lets go at most every so often when told to", async () => {
    vi.useFakeTimers();
    try {
      const cache = new LabCache<number>(60_000, 4, 15_000);
      let reads = 0;
      const read = async () => ++reads;
      await cache.get("k", read);
      labDataChanged();
      expect(await cache.get("k", read)).toBe(2);
      labDataChanged();
      vi.advanceTimersByTime(14_000);
      expect(await cache.get("k", read)).toBe(2);
      vi.advanceTimersByTime(1_000);
      expect(await cache.get("k", read)).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the version", () => {
  it("moves with every change, and only then", () => {
    const before = labDataVersion();
    expect(labDataVersion()).toBe(before);
    labDataChanged();
    expect(labDataVersion()).not.toBe(before);
  });
});

/** Routes that take a write method without changing lab data themselves, each with its reason. */
const WRITES_NOTHING: Record<string, string> = {
  "lab-records/import/sheet": "reads an uploaded workbook",
  "lab-records/resolve": "looks Sample IDs up",
  "lab-settings": "setLabSettings says so itself",
  "odoo-sync": "the Odoo queue is on no lab page",
};

describe("every route that writes lab data says so", () => {
  const ROOT = join(process.cwd(), "src", "app", "api", "(lab)");
  const routes = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? routes(dir ? `${dir}/${entry.name}` : entry.name) : entry.name === "route.ts" ? [dir] : []
    );

  for (const route of routes("")) {
    const source = readFileSync(join(ROOT, route, "route.ts"), "utf8");
    const writes = source.match(/export (?:const|async function) (?:POST|PUT|PATCH|DELETE)\b/g)?.length ?? 0;
    if (writes === 0 || route in WRITES_NOTHING) continue;
    it(route, () => {
      expect(source.match(/labDataChanged\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(writes);
    });
  }
});
