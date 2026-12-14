"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/core/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/core/components/ui/dialog";
import { InlineNotice } from "@/core/components/ui/inline-notice";
import { toast } from "@/core/components/ui/toast";
import type { ApiResult } from "@/core/types";
import { withBasePath } from "@/core/lib/http/base-path";
import { IoCheckmarkDoneOutline, IoReloadOutline } from "react-icons/io5";

/** Each move: where it posts and the words it uses. */
const MOVES = {
  report: { endpoint: "/api/samples/report", messages: "samples.report" },
  finalReport: { endpoint: "/api/samples/final-report", messages: "samples.finalReport" },
} as const;

/**
 * Moving samples on one stage: the analyst from ANALISA to REPORT (one from
 * its page, or every ticked one from the entry list), or the Database team
 * from REPORT to FINAL REPORT. Asks first, as only the lab admin can move a
 * sample back.
 */
export function MoveToReportButton({
  sampleIds,
  skipped = 0,
  onMoved,
  to = "report",
}: {
  /** The samples on the stage they move from; with none, there is nothing to move. */
  sampleIds: string[];
  /** Ticked samples on any other stage, said before anything is moved. */
  skipped?: number;
  /** Called once they have moved; the page is refreshed when it is not given. */
  onMoved?: () => void;
  /** The stage they move to; REPORT unless said. */
  to?: keyof typeof MOVES;
}) {
  const move = MOVES[to];
  const t = useTranslations(move.messages);
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(withBasePath(move.endpoint), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: sampleIds }),
      });
      const result: ApiResult<{ moved: number; skipped: number }> = await response.json();
      if (!result.success) {
        setError(result.error || tCommon("networkError"));
        return;
      }
      toast(t("done", { count: result.data.moved }));
      setOpen(false);
      if (onMoved) onMoved();
      else router.refresh();
    } catch {
      setError(tCommon("networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="outline"
        className="gap-2"
        disabled={sampleIds.length === 0}
        title={sampleIds.length === 0 ? t("none") : undefined}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <IoCheckmarkDoneOutline className="size-4" />
        {t("button")}
      </Button>

      <Dialog open={open} onOpenChange={(value) => (busy ? null : setOpen(value))}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("title", { count: sampleIds.length })}</DialogTitle>
            <DialogDescription>
              {t("body")}
              {skipped > 0 ? ` ${t("skipped", { count: skipped })}` : ""}
            </DialogDescription>
          </DialogHeader>
          <InlineNotice tone="error">{error}</InlineNotice>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {tCommon("cancel")}
            </Button>
            <Button className="gap-2" disabled={busy} onClick={() => void submit()}>
              {busy ? <IoReloadOutline className="size-4 animate-spin" /> : null}
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
