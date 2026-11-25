import "server-only";
import type { OdooConfig } from "@/modules/lab/lib/odoo/odoo-config";

/**
 * Odoo's external API, over JSON-RPC (/jsonrpc): sign in once for the user id,
 * then call model methods with it and the API key. The fetch is passed in so
 * it can be tested without a server, as checkMobileServerUrl does.
 */

/**
 * A failed call. `transport`: Odoo could not be reached or did not answer as
 * Odoo, so every call fails alike. `server`: Odoo answered and refused, which
 * may be down to one record's values.
 */
export class OdooError extends Error {
  constructor(
    message: string,
    readonly kind: "transport" | "server"
  ) {
    super(message);
    this.name = "OdooError";
  }
}

interface RpcAnswer<T> {
  result?: T;
  error?: { message?: string; data?: { message?: string; name?: string } };
}

export interface OdooClient {
  /** Signs in and returns the user id; throws when the user or API key is wrong. */
  authenticate(): Promise<number>;
  /** Calls `method` on `model` with `args`, signed in as the integration user. */
  call<T>(model: string, method: string, args: unknown[]): Promise<T>;
}

export function odooClient(config: OdooConfig, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): OdooClient {
  let uid: number | null = null;

  async function rpc<T>(service: string, method: string, args: unknown[]): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/jsonrpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "call", params: { service, method, args }, id: Date.now() }),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new OdooError(`Odoo is unreachable at ${config.url}: ${error instanceof Error ? error.message : String(error)}`, "transport");
    }
    if (!response.ok) throw new OdooError(`Odoo answered HTTP ${response.status}.`, "transport");
    const body = (await response.json().catch(() => null)) as RpcAnswer<T> | null;
    if (!body) throw new OdooError("Odoo answered with something that is not JSON-RPC.", "transport");
    if (body.error) {
      const detail = body.error.data?.message || body.error.message || "Unknown Odoo error.";
      throw new OdooError(body.error.data?.name ? `${body.error.data.name}: ${detail}` : detail, "server");
    }
    return body.result as T;
  }

  async function authenticate(): Promise<number> {
    const id = await rpc<number | false>("common", "authenticate", [config.db, config.username, config.apiKey, {}]);
    // Every call would fail the same way: as good as unreachable.
    if (!id) throw new OdooError(`Odoo refused the sign-in of "${config.username}" on database "${config.db}".`, "transport");
    uid = id;
    return id;
  }

  return {
    authenticate,
    async call<T>(model: string, method: string, args: unknown[]) {
      const id = uid ?? (await authenticate());
      return rpc<T>("object", "execute_kw", [config.db, id, config.apiKey, model, method, args]);
    },
  };
}
