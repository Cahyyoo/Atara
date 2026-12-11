import { TtlCache } from "@/core/lib/ttl-cache";

/**
 * The lab's data, as a number that goes up with every change to it.
 *
 * Two things follow from it. Every cached answer over lab data (`LabCache`)
 * is dropped the moment the number moves, so whoever asks next is given what
 * is stored now, however small the change. And an open page asks for the
 * number every few seconds (/api/lab-changes) and reads its rows again only
 * when it has moved.
 *
 * So every route that writes lab data calls `labDataChanged()` once its write
 * is committed -- lab-data.test.ts fails for one that does not. What is
 * changed in MySQL by hand is not seen here; the caches' lifetimes are what
 * bring that in.
 *
 * On globalThis, because the pages and the API are separate bundles: a plain
 * module variable is two variables, and a write through the API would leave
 * the pages' caches as they were. One process (PM2 fork mode) is assumed.
 */
const shared = globalThis as unknown as { labData?: { since: number; changes: number } };
const data = (shared.labData ??= { since: Date.now(), changes: 0 });

/** The state of the data as a string: a restart is told apart from no change. */
export function labDataVersion(): string {
  return `${data.since}.${data.changes}`;
}

/** Called after a write to lab data is committed. */
export function labDataChanged(): void {
  data.changes += 1;
}

/** A cache over lab data: nothing it holds outlives a change to that data. */
export class LabCache<T> extends TtlCache<T> {
  private seen = data.changes;
  private droppedAt = 0;

  constructor(
    ttlMs: number,
    maxEntries?: number,
    /** Let go of its answers at most this often, for what is too heavy to work out on every scan. */
    private readonly everyMs = 0
  ) {
    super(ttlMs, maxEntries);
  }

  override get(key: string, compute: () => Promise<T>, now?: number): Promise<T> {
    if (this.seen !== data.changes && Date.now() - this.droppedAt >= this.everyMs) {
      this.invalidate();
      this.seen = data.changes;
      this.droppedAt = Date.now();
    }
    return super.get(key, compute, now);
  }
}
