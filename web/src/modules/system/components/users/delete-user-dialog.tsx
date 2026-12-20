"use client";

import { useState } from "react";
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
import { personaLabelKeys } from "@/core/lib/auth/role-labels";
import type { UserDTO } from "@/modules/system/types";
import { IoReloadOutline } from "react-icons/io5";
import { withBasePath } from "@/core/lib/http/base-path";

/**
 * Deleting an account for good. The server refuses one that has done any
 * work (it is deactivated instead); the dialog says so before, and words the
 * refusal itself after.
 */
export function DeleteUserDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: UserDTO | null;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const t = useTranslations("users.delete");
  const tDialog = useTranslations("users.dialog");
  const tCommon = useTranslations("common");
  const [error, setError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  function close() {
    setError(null);
    onClose();
  }

  async function remove() {
    if (!target) return;
    setError(null);
    setIsDeleting(true);

    try {
      const response = await fetch(withBasePath(`/api/users/${target.id}`), { method: "DELETE" });
      const result = await response.json();

      if (!response.ok || !result.success) {
        setError(result.code === "HAS_HISTORY" ? t("hasHistory") : (result.error ?? tCommon("networkError")));
        return;
      }

      toast(t("done", { name: target.name }));
      onDeleted(target.id);
      close();
    } catch {
      setError(tCommon("networkError"));
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !isDeleting) close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        {target ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>
                {t("confirm", { name: target.name, role: tDialog(personaLabelKeys(target).name) })}
              </DialogDescription>
            </DialogHeader>

            <p className="text-sm text-muted-foreground">{t("note")}</p>

            <InlineNotice tone="error">{error}</InlineNotice>

            <DialogFooter>
              <Button type="button" variant="outline" disabled={isDeleting} onClick={close}>
                {tCommon("cancel")}
              </Button>
              <Button type="button" variant="destructive" className="gap-2" disabled={isDeleting} onClick={remove}>
                {isDeleting ? <IoReloadOutline className="size-4 animate-spin" /> : null}
                {t("action")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
