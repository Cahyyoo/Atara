"use client";

import { useState, type FormEvent } from "react";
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
import type { ApiResult } from "@/core/types";
import type { UserDTO } from "@/modules/system/types";
import { IoReloadOutline } from "react-icons/io5";
import { withBasePath } from "@/core/lib/http/base-path";
import { PasswordFields, passwordProblem } from "@/modules/system/components/users/password-fields";

/**
 * A forgotten password: the administrator types a new one and hands it over.
 * Every device the account is signed in on is signed out. The dialog names the
 * person, since it signs them out.
 */
export function ResetPasswordDialog({
  target,
  onClose,
  onReset,
}: {
  target: UserDTO | null;
  onClose: () => void;
  onReset: (user: UserDTO) => void;
}) {
  const t = useTranslations("users.setPassword");
  const tDialog = useTranslations("users.dialog");
  const tCommon = useTranslations("common");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isResetting, setIsResetting] = useState(false);

  function close() {
    setPassword("");
    setConfirm("");
    setError(null);
    onClose();
  }

  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) return;
    const problem = passwordProblem(password, confirm);
    if (problem) {
      setError(tDialog(problem));
      return;
    }
    setError(null);
    setIsResetting(true);

    try {
      const response = await fetch(withBasePath(`/api/users/${target.id}/reset-password`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const result: ApiResult<UserDTO> = await response.json();

      if (!result.success) {
        setError(result.error);
        return;
      }

      toast(t("done", { name: target.name }));
      onReset(result.data);
      close();
    } catch {
      setError(tCommon("networkError"));
    } finally {
      setIsResetting(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !isResetting) {
          close();
        }
      }}
    >
      <DialogContent className="sm:max-w-sm">
        {target ? (
          <form onSubmit={reset} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>
                {t("confirm", {
                  name: target.name,
                  role: tDialog(personaLabelKeys(target).name),
                })}
              </DialogDescription>
            </DialogHeader>

            <PasswordFields
              idSuffix="set-password"
              password={password}
              confirm={confirm}
              onPasswordChange={setPassword}
              onConfirmChange={setConfirm}
            />

            <InlineNotice tone="error">{error}</InlineNotice>

            <DialogFooter>
              <Button type="button" variant="outline" disabled={isResetting} onClick={close}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" className="gap-2" disabled={isResetting}>
                {isResetting ? <IoReloadOutline className="size-4 animate-spin" /> : null}
                {t("action")}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
