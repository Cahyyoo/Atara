"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/core/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/core/components/ui/card";
import { toast } from "@/core/components/ui/toast";
import { apiFetch, jsonBody } from "@/core/lib/http/api-client";

interface Status {
  configured: boolean;
  url: string | null;
  db: string | null;
  pending: number;
  failing: number;
  lastError: string | null;
  lastSentAt: string | null;
}

/** How often the panel looks again while it is open: the queue empties every couple of seconds. */
const REFRESH_MS = 5_000;

/**
 * Sending lab records to Odoo: where to, how many wait, the last error, and
 * two buttons -- test the connection, and send every record again. Where they
 * go is set on the server (ODOO_* in .env), not here: the API key is a secret.
 */
export function OdooSyncPanel() {
  const t = useTranslations("odooSync");
  const format = useFormatter();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<"test" | "resyncAll" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const outcome = await apiFetch<Status>("/api/odoo-sync");
    if (outcome.ok) setStatus(outcome.data);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  async function run(action: "test" | "resyncAll") {
    setBusy(action);
    setError(null);
    const outcome = await apiFetch<{ uid: number; records: number } | { queued: number }>(
      "/api/odoo-sync",
      jsonBody("POST", { action })
    );
    setBusy(null);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    toast("queued" in outcome.data ? t("queued", { count: outcome.data.queued }) : t("connected", { count: outcome.data.records }));
    void load();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {status === null ? (
          <p className="text-muted-foreground">{t("loading")}</p>
        ) : !status.configured ? (
          <p className="text-muted-foreground">{t("notConfigured")}</p>
        ) : (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">{t("target")}</dt>
              <dd className="font-mono break-all">
                {status.url} · {status.db}
              </dd>
              <dt className="text-muted-foreground">{t("pending")}</dt>
              <dd>
                {t("pendingCount", { count: status.pending })}
                {status.failing > 0 ? <span className="text-destructive"> · {t("failingCount", { count: status.failing })}</span> : null}
              </dd>
              <dt className="text-muted-foreground">{t("lastSent")}</dt>
              <dd>{status.lastSentAt ? format.dateTime(new Date(status.lastSentAt), { dateStyle: "medium", timeStyle: "medium" }) : "—"}</dd>
            </dl>
            {status.lastError && status.failing > 0 ? (
              <p className="rounded-lg bg-destructive/10 p-2 font-mono text-xs break-all text-destructive">{status.lastError}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => run("test")}>
                {busy === "test" ? t("testing") : t("test")}
              </Button>
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => run("resyncAll")}>
                {busy === "resyncAll" ? t("queueing") : t("resyncAll")}
              </Button>
            </div>
          </>
        )}
        {error ? (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
