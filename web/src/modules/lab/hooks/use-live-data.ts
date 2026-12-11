"use client";

import { useEffect, useRef } from "react";
import { useVisibleInterval } from "@/core/hooks/use-visible-interval";
import { withBasePath } from "@/core/lib/http/base-path";
import type { ApiResult } from "@/core/types";

/** How often an open, visible page asks whether anything has changed. */
export const LIVE_CHECK_MS = 5_000;
/** The least time between two reloads of a page's rows, however fast changes come. */
export const LIVE_RELOAD_MS = 10_000;
/** The same where the reload is a heavy one: a text search, the activity list. */
export const LIVE_HEAVY_RELOAD_MS = 30_000;

export interface LiveOptions {
  /** Waits while true: rows are ticked, and must not move under the tick. */
  hold?: boolean;
  minMs?: number;
  /** The data's version when the page was rendered, where the server rendered it. */
  initialVersion?: string;
}

/**
 * Calls `reload` when the lab's data has changed since it was last called --
 * by the mobile app, or by somebody else on the website -- so the page follows
 * without being refreshed. Nothing is loaded while nothing has changed; an
 * open dialog or ticked rows put it off until they are gone.
 */
export function useLiveData(
  reload: () => void,
  { hold = false, minMs = LIVE_RELOAD_MS, initialVersion }: LiveOptions = {}
) {
  const shown = useRef<string | null>(initialVersion ?? null);
  const reloadedAt = useRef(0);
  const asking = useRef(false);

  async function check() {
    if (asking.current) return;
    asking.current = true;
    try {
      const response = await fetch(withBasePath("/api/lab-changes"), { cache: "no-store" });
      const body: ApiResult<{ version: string }> = await response.json();
      if (!body.success) return;
      const { version } = body.data;
      shown.current ??= version;
      if (version === shown.current) return;
      // Put off, not dropped: the version shown stays the old one, so the next check asks again.
      if (hold || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (Date.now() - reloadedAt.current < minMs) return;
      shown.current = version;
      reloadedAt.current = Date.now();
      reload();
    } catch {
      // Offline for a moment: the next check will say.
    } finally {
      asking.current = false;
    }
  }

  // The version the page opens on.
  useEffect(() => {
    void check();
    // Once; the interval below is what keeps asking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useVisibleInterval(() => void check(), LIVE_CHECK_MS);
}

/**
 * The same for a table: asks `url` again and hands on what it answers. The
 * rows on screen stay until the new ones are in, and a failure leaves them
 * alone; an answer to a question since changed is dropped.
 */
export function useLiveQuery<T>(url: string, apply: (data: T) => void, options?: LiveOptions) {
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [url]);

  useLiveData(async () => {
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch(withBasePath(url), { signal: controller.signal });
      const body: ApiResult<T> = await response.json();
      if (body.success && !controller.signal.aborted) apply(body.data);
    } catch {
      // Offline for a moment, or overtaken: keep what is on screen.
    }
  }, options);
}
