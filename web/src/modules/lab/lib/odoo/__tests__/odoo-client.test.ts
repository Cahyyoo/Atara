import { describe, expect, it, vi } from "vitest";
import { odooClient, OdooError } from "@/modules/lab/lib/odoo/odoo-client";
import { odooConfig } from "@/modules/lab/lib/odoo/odoo-config";

/** Odoo's JSON-RPC, against a fake server. */

const config = { url: "http://odoo.test", db: "stargate_local3", username: "atara", apiKey: "key" };

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fakeOdoo(handler: (params: { service: string; method: string; args: unknown[] }) => unknown) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { params } = JSON.parse(String(init?.body));
    return answer(handler(params));
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("the Odoo client", () => {
  it("signs in once, then calls model methods with the user id and the API key", async () => {
    const fetchImpl = fakeOdoo(({ service, method }) =>
      service === "common" ? { result: 7 } : method === "execute_kw" ? { result: ["rec1"] } : null
    );
    const client = odooClient(config, fetchImpl);
    expect(await client.call("stargate.atara.lab.record", "atara_upsert", [[{ atara_id: "rec1" }]])).toEqual(["rec1"]);
    await client.call("stargate.atara.lab.record", "atara_unlink", [["x"]]);

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const calls = fetchImpl.mock.calls.map(([url, init]) => [url, JSON.parse(String((init as RequestInit).body)).params]);
    expect(calls[0]).toEqual(["http://odoo.test/jsonrpc", { service: "common", method: "authenticate", args: ["stargate_local3", "atara", "key", {}] }]);
    expect(calls[1][1]).toEqual({
      service: "object",
      method: "execute_kw",
      args: ["stargate_local3", 7, "key", "stargate.atara.lab.record", "atara_upsert", [[{ atara_id: "rec1" }]]],
    });
  });

  it("names a refused sign-in as a transport failure: every call would fail alike", async () => {
    const client = odooClient(config, fakeOdoo(() => ({ result: false })));
    await expect(client.authenticate()).rejects.toMatchObject({ kind: "transport", message: expect.stringContaining('"atara"') });
  });

  it("passes on Odoo's own reason for a refused call", async () => {
    const fetchImpl = fakeOdoo(({ service }) =>
      service === "common"
        ? { result: 7 }
        : { error: { message: "Odoo Server Error", data: { name: "odoo.exceptions.AccessError", message: "No access to Atara Lab." } } }
    );
    const error = await odooClient(config, fetchImpl).call("m", "atara_upsert", [[]]).catch((caught) => caught);
    expect(error).toBeInstanceOf(OdooError);
    expect(error).toMatchObject({ kind: "server", message: "odoo.exceptions.AccessError: No access to Atara Lab." });
  });

  it("says Odoo is unreachable when nothing answers", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(odooClient(config, fetchImpl).authenticate()).rejects.toMatchObject({
      kind: "transport",
      message: expect.stringContaining("unreachable"),
    });
  });

  it("is switched off until all four settings are there", () => {
    expect(odooConfig({ ODOO_URL: "http://odoo.test/", ODOO_DB: "d", ODOO_USERNAME: "u", ODOO_API_KEY: "k" })).toEqual({
      url: "http://odoo.test",
      db: "d",
      username: "u",
      apiKey: "k",
    });
    expect(odooConfig({ ODOO_URL: "http://odoo.test", ODOO_DB: "d", ODOO_USERNAME: "u" })).toBeNull();
  });
});
