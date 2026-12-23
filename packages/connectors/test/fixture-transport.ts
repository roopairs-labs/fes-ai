import type { Transport } from "../src/core/http";

const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;

export type SeenRequest = { url: URL; method: string; headers: Headers };
export type Route = (url: URL, init: RequestInit) => Response | Promise<Response> | null;

export function fixture(name: string): Promise<string> {
  return Bun.file(`${FIXTURES}${name}`).text();
}

async function fileResponse(name: string): Promise<Response> {
  return new Response(await fixture(name), { status: 200 });
}

/** Serves saved fixtures by host and path. robots.txt is 404 (no rules) unless a route says otherwise. */
export const fixtureRoutes: Route[] = [
  (u) =>
    u.host === "cfesa.com" && u.pathname === "/wp-json/directorist/v1/listings"
      ? u.searchParams.get("page") === "1"
        ? fileResponse("cfesa-listings-page1.json")
        : new Response("[]")
      : null,
  (u) =>
    u.host === "www.hobartcorp.com" && u.pathname === "/locations"
      ? fileResponse("hobart-locations.html")
      : null,
  (u) =>
    u.host === "www.hobartcorp.com" && u.pathname === "/api/locations/zipsearch"
      ? fileResponse("hobart-zipsearch.json")
      : null,
  (u, init) =>
    u.host === "www.alto-shaam.com" &&
    u.pathname === "/en-US/RsdListing/GetData" &&
    init.method === "POST"
      ? fileResponse("alto-shaam-getdata.json")
      : null,
  (u) =>
    u.host === "halocatorprod.powerappsportals.com" && u.pathname === "/ServiceRepLocator/"
      ? fileResponse("hoshizaki-locator.html")
      : null,
  (u) =>
    u.host === "www.truemfg.com" &&
    u.pathname === "/wp-admin/admin-ajax.php" &&
    u.searchParams.get("action") === "store_search"
      ? fileResponse("true-store-search.json")
      : null,
  (u) =>
    u.host === "wswrapper.bullseyelocations.com" &&
    u.pathname === "/InterfaceConfiguration/GetInterfaceConfiguration"
      ? fileResponse("bullseye-pitco-config.json")
      : null,
  (u) =>
    u.host === "ws.bullseyelocations.com" && u.pathname === "/RestSearch.svc/DoSearch2"
      ? fileResponse("bullseye-pitco-search.json")
      : null,
  (u) =>
    u.host === "api.zippopotam.us" && u.pathname === "/us/94122"
      ? fileResponse("zippopotam-94122.json")
      : null,
];

export function fixtureTransport(extraRoutes: Route[] = []): {
  transport: Transport;
  seen: SeenRequest[];
} {
  const seen: SeenRequest[] = [];
  const transport: Transport = async (raw, init) => {
    const url = new URL(raw);
    seen.push({ url, method: init.method ?? "GET", headers: new Headers(init.headers) });
    for (const route of [...extraRoutes, ...fixtureRoutes]) {
      const response = await route(url, init);
      if (response) return response;
    }
    if (url.pathname === "/robots.txt") return new Response("not found", { status: 404 });
    throw new Error(
      `No fixture for ${init.method ?? "GET"} ${url.href}; tests never touch the network`,
    );
  };
  return { transport, seen };
}

export const noSleep = async () => {};
