"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/core/components/ui/input";
import { Label } from "@/core/components/ui/label";
import { IoEyeOffOutline, IoEyeOutline } from "react-icons/io5";

/**
 * The message key for what is wrong with a password an administrator typed,
 * or null when it can be sent. The server holds the same minimum.
 */
export function passwordProblem(password: string, confirm: string): "tooShort" | "mismatch" | null {
  if (password.length < 8) return "tooShort";
  if (password !== confirm) return "mismatch";
  return null;
}

/** A new password typed twice, with an eye to show what was typed. */
export function PasswordFields({
  idSuffix,
  password,
  confirm,
  onPasswordChange,
  onConfirmChange,
}: {
  idSuffix: string;
  password: string;
  confirm: string;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
}) {
  const t = useTranslations("users.dialog");
  const [visible, setVisible] = useState(false);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`password-${idSuffix}`}>{t("password")}</Label>
        <div className="relative">
          <Input
            id={`password-${idSuffix}`}
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            required
            minLength={8}
            className="pr-9"
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
            aria-label={visible ? t("hidePassword") : t("showPassword")}
            onClick={() => setVisible((value) => !value)}
          >
            {visible ? <IoEyeOffOutline className="size-4" /> : <IoEyeOutline className="size-4" />}
          </button>
        </div>
        <p className="text-xs text-muted-foreground">{t("passwordHint")}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`confirm-${idSuffix}`}>{t("confirmPassword")}</Label>
        <Input
          id={`confirm-${idSuffix}`}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(event) => onConfirmChange(event.target.value)}
        />
      </div>
    </>
  );
}
