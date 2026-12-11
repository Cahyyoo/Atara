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

/**
 * The analyst moving samples on from ANALISA to REPORT: one from its page, or
 * every ticked one from the entry list. Asks first, as only the lab admin can
 * move a sample back.
 */
export function MoveToReportButton({
  sampleIds,
  skipped = 0,
  onMoved,
}: {
  /** The samples in ANALISA; with none, there is nothing to move. */
  sampleIds: string[];
  /** Ticked samples on another stage, said before anything is moved. */
  skipped?: number;
  /** Called once they have moved; the page is refreshed when it is not given. */
  onMoved?: () => void;
}) {
  const t = useTranslations("samples.report");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(withBasePath("/api/samples/report"), {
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
