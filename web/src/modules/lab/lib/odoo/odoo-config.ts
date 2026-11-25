import "server-only";

/**
 * Where the lab records go in Odoo, from the environment (.env.example). The
 * API key is a secret, kept with the other secrets rather than in the
 * database. Unset, the sync is off: nothing is queued and nothing is sent.
 */
export interface OdooConfig {
  /** The Odoo server, without a trailing slash: "http://localhost:8069". */
  url: string;
  db: string;
  username: string;
  /** An API key of the integration user (Preferences → Account Security), used in place of its password. */
  apiKey: string;
}

export function odooConfig(env: Record<string, string | undefined> = process.env): OdooConfig | null {
  const url = env.ODOO_URL?.trim().replace(/\/+$/, "") ?? "";
  const db = env.ODOO_DB?.trim() ?? "";
  const username = env.ODOO_USERNAME?.trim() ?? "";
  const apiKey = env.ODOO_API_KEY?.trim() ?? "";
  if (!url || !db || !username || !apiKey) return null;
  return { url, db, username, apiKey };
}

export const isOdooConfigured = (env: Record<string, string | undefined> = process.env) => odooConfig(env) !== null;

/** The Odoo model the lab records are kept in (the stargate_atara_lab module). */
export const ODOO_MODEL = "stargate.atara.lab.record";
