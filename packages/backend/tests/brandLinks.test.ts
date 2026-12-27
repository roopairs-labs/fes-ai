import { describe, expect, test } from "bun:test";
import { PoliteHttp, type Transport } from "@fes/connectors";

import { BRAND_RESOURCES, type BrandResource } from "../convex/builtinSkills/brandResources";
import { checkBrandLinks } from "../scripts/verify-fm-brand-urls";

/* The brand table's link check against made-up answers. Nothing here touches the network. */

function web(answer: (url: URL) => Response) {
  const asked: { url: URL; agent: string | null }[] = [];
  const transport: Transport = async (raw, init) => {
    const url = new URL(raw);
    asked.push({ url, agent: new Headers(init.headers).get("user-agent") });
    return answer(url);
  };
  return { asked, http: new PoliteHttp({ transport, sleep: async () => undefined }) };
}

const TRUE: BrandResource = {
  brand: "True",
  domain: "truemfg.com",
  equipment: "refrigeration",
  parts: "https://www.truemfg.com/parts",
  manuals: "https://www.truemfg.com/manuals",
  serviceLocator: null,
  warranty: null,
};

describe("the brand table's link check", () => {
  test("opens only brands our terms review cleared, and leaves the rest to a person", async () => {
    const { asked, http } = web(() => new Response("ok"));
    const checks = await checkBrandLinks(BRAND_RESOURCES, http);
    const brandsWith = (result: string) => [...new Set(checks.filter((c) => c.result === result).map((c) => c.brand))];
    expect(brandsWith("ok")).toEqual(["True", "Rational", "Alto-Shaam", "Pitco", "Jackson", "Southbend"]);
    expect(brandsWith("by hand")).toEqual([
      "Hobart",
      "Vulcan",
      "Hoshizaki",
      "Manitowoc",
      "Scotsman",
      "Frymaster",
      "Garland",
      "Traulsen",
      "Cleveland",
    ]);
    expect([...new Set(asked.map(({ url }) => url.host))]).toEqual([
      "www.truemfg.com",
      "www.rational-online.com",
      "www.alto-shaam.com",
      "www.pitco.com",
      "www.jacksonwws.com",
      "southbendnc.com",
    ]);
  });

  test("reads robots.txt first, stays out of what it disallows, and names FES AI", async () => {
    const { asked, http } = web((url) =>
      url.pathname === "/robots.txt" ? new Response("User-agent: *\nDisallow: /manuals") : new Response("ok"),
    );
    const checks = await checkBrandLinks([TRUE], http);
    expect(asked.map(({ url }) => url.pathname)).toEqual(["/robots.txt", "/parts"]);
    expect(checks.map((c) => c.result)).toEqual(["ok", "by hand"]);
    for (const { agent } of asked) expect(agent).toContain("FES-AI-Connectors");
  });

  test("a dead page is broken; a redirect to another address or a refusal is for a person to judge", async () => {
    const answers: Record<string, () => Response> = {
      "/gone": () => new Response("", { status: 404 }),
      "/moved": () => new Response("", { status: 301, headers: { location: "https://truemfg.com/moved" } }),
      "/refused": () => new Response("", { status: 403 }),
    };
    const { http } = web((url) => answers[url.pathname]?.() ?? new Response("", { status: 404 }));
    const row = {
      ...TRUE,
      parts: "https://www.truemfg.com/gone",
      manuals: "https://www.truemfg.com/moved",
      warranty: "https://www.truemfg.com/refused",
    };
    expect((await checkBrandLinks([row], http)).map(({ result, why }) => [result, why])).toEqual([
      ["broken", "HTTP 404"],
      ["by hand", "redirects to another address"],
      ["by hand", "the site refused us with HTTP 403"],
    ]);
  });
});
