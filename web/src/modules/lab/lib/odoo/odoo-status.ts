import "server-only";
import { prisma } from "@/core/lib/prisma";
import { ODOO_MODEL, odooConfig } from "@/modules/lab/lib/odoo/odoo-config";
import { odooClient } from "@/modules/lab/lib/odoo/odoo-client";
import { syncState } from "@/modules/lab/lib/odoo/odoo-sync-worker";

/** The Odoo sync as the lab settings page shows it. Never the API key. */
export interface OdooSyncStatus {
  configured: boolean;
  url: string | null;
  db: string | null;
  /** Records waiting to be sent. */
  pending: number;
  /** Of those, the ones that failed at least once and wait for another try. */
  failing: number;
  /** The newest error a waiting record carries, or what this server last ran into. */
  lastError: string | null;
  lastSentAt: string | null;
}

export async function getOdooSyncStatus(): Promise<OdooSyncStatus> {
  const config = odooConfig();
  const [pending, failing, failed] = await Promise.all([
    prisma.odooSyncQueue.count(),
    prisma.odooSyncQueue.count({ where: { attempts: { gt: 0 } } }),
    prisma.odooSyncQueue.findFirst({
      where: { lastError: { not: null } },
      orderBy: { nextAttemptAt: "desc" },
      select: { lastError: true },
    }),
  ]);
  return {
    configured: config !== null,
    url: config?.url ?? null,
    db: config?.db ?? null,
    pending,
    failing,
    lastError: failed?.lastError ?? (failing > 0 ? syncState.lastError : null),
    lastSentAt: syncState.lastSentAt?.toISOString() ?? null,
  };
}

/**
 * Signs in to Odoo and counts the lab records there: proves the address, the
 * database, the user and its API key, and that the Atara Lab module is
 * installed and readable. Throws OdooError with Odoo's reason otherwise.
 */
export async function testOdooConnection(fetchImpl: typeof fetch = fetch): Promise<{ uid: number; records: number }> {
  const config = odooConfig();
  if (!config) throw new Error("Odoo is not configured: set ODOO_URL, ODOO_DB, ODOO_USERNAME and ODOO_API_KEY.");
  const client = odooClient(config, fetchImpl);
  const uid = await client.authenticate();
  const records = await client.call<number>(ODOO_MODEL, "search_count", [[["active", "in", [true, false]]]]);
  return { uid, records };
}
