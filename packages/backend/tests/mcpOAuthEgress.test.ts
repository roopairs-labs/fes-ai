import { afterEach, describe, expect, test } from "bun:test";

import { discoverAuthServer, exchangeCode, registerClient } from "../convex/inference/mcpOAuth";

/* OAuth discovery, client registration and the token request fetch URLs a
   server chose. fetch never follows their redirects: discovery follows up
   to three by hand, re-checking each hop as a public https host;
   registration follows only a same-origin 307 or 308 (up to three), which
   keep the POST body; token requests refuse any redirect. Every answer is
   read with a byte cap. Nothing here touches the network. */

const MCP = "https://mcp.example.com/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Route = (init: RequestInit | undefined) => Response;

function serve(routes: Record<string, Route>) {
  const seen: { url: string; redirect?: RequestRedirect }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, redirect: init?.redirect });
    const route = routes[url];
    if (!route) return new Response("not found", { status: 404 });
    return route(init);
  }) as typeof fetch;
  return seen;
}

const redirect = (location: string, status = 302): Route => () =>
  new Response(null, { status, headers: { location } });

const META = {
  authorization_endpoint: "https://auth.example.com/authorize",
  token_endpoint: "https://auth.example.com/token",
  registration_endpoint: "https://auth.example.com/register",
};
const PRM = { authorization_servers: ["https://auth.example.com"] };

describe("discovery redirects", () => {
  test("every discovery GET asks fetch not to follow redirects", async () => {
    const seen = serve({
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": () => Response.json(PRM),
      "https://auth.example.com/.well-known/oauth-authorization-server": () => Response.json(META),
    });
    const meta = await discoverAuthServer(MCP);
    expect(meta.tokenEndpoint).toBe(META.token_endpoint);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.redirect === "manual")).toBe(true);
  });

  test("a redirect to a public https host is followed and re-checked", async () => {
    serve({
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": redirect(
        "/.well-known/oauth-protected-resource",
      ),
      "https://mcp.example.com/.well-known/oauth-protected-resource": () => Response.json(PRM),
      "https://auth.example.com/.well-known/oauth-authorization-server": redirect(
        "https://login.example.org/meta",
        301,
      ),
      "https://login.example.org/meta": () => Response.json(META),
    });
    const meta = await discoverAuthServer(MCP);
    expect(meta.authorizationEndpoint).toBe(META.authorization_endpoint);
  });

  for (const target of [
    "http://169.254.169.254/latest/meta-data/",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::ffff:a9fe:a9fe]/",
    "https://localhost./",
    "https://10.0.0.5/admin",
  ]) {
    test(`a redirect to ${target} is never fetched`, async () => {
      const seen = serve({
        "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": redirect(target),
        "https://mcp.example.com/.well-known/oauth-protected-resource": redirect(target),
        "https://mcp.example.com/.well-known/oauth-authorization-server/mcp": redirect(target),
        "https://mcp.example.com/.well-known/openid-configuration/mcp": redirect(target),
        "https://mcp.example.com/.well-known/oauth-authorization-server": redirect(target),
        "https://mcp.example.com/.well-known/openid-configuration": redirect(target),
      });
      await expect(discoverAuthServer(MCP)).rejects.toThrow(/doesn't advertise OAuth/);
      expect(seen.every((s) => s.url.startsWith("https://mcp.example.com/"))).toBe(true);
    });
  }

  test("more than three hops is refused", async () => {
    const hops: Record<string, Route> = {
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": () => Response.json(PRM),
    };
    const base = "https://auth.example.com/.well-known/oauth-authorization-server";
    hops[base] = redirect("https://auth.example.com/h1");
    hops["https://auth.example.com/h1"] = redirect("https://auth.example.com/h2");
    hops["https://auth.example.com/h2"] = redirect("https://auth.example.com/h3");
    hops["https://auth.example.com/h3"] = redirect("https://auth.example.com/h4");
    hops["https://auth.example.com/h4"] = () => Response.json(META);
    const seen = serve(hops);
    await expect(discoverAuthServer(MCP)).rejects.toThrow(/doesn't advertise OAuth/);
    expect(seen.some((s) => s.url === "https://auth.example.com/h4")).toBe(false);
  });

  test("exactly three hops still works", async () => {
    const base = "https://auth.example.com/.well-known/oauth-authorization-server";
    serve({
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": () => Response.json(PRM),
      [base]: redirect("https://auth.example.com/h1"),
      "https://auth.example.com/h1": redirect("https://auth.example.com/h2"),
      "https://auth.example.com/h2": redirect("https://auth.example.com/h3"),
      "https://auth.example.com/h3": () => Response.json(META),
    });
    const meta = await discoverAuthServer(MCP);
    expect(meta.tokenEndpoint).toBe(META.token_endpoint);
  });

  test("an oversized metadata document reads as missing", async () => {
    serve({
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": () => Response.json(PRM),
      "https://auth.example.com/.well-known/oauth-authorization-server": () =>
        new Response("{}", { headers: { "content-length": String(2 * 1024 * 1024) } }),
    });
    await expect(discoverAuthServer(MCP)).rejects.toThrow(/doesn't advertise OAuth/);
  });
});

describe("registration and token requests refuse redirects", () => {
  test("registration POST is manual and a 307 is refused, not re-posted", async () => {
    const seen = serve({
      "https://auth.example.com/register": redirect("http://169.254.169.254/", 307),
    });
    await expect(
      registerClient({
        registrationEndpoint: "https://auth.example.com/register",
        redirectUri: "https://app.example.com/mcp/oauth/callback",
      }),
    ).rejects.toThrow(/redirected \(HTTP 307\)/);
    expect(seen).toEqual([{ url: "https://auth.example.com/register", redirect: "manual" }]);
  });

  const REG = "https://auth.example.com/register";
  const registerArgs = {
    registrationEndpoint: REG,
    redirectUri: "https://app.example.com/mcp/oauth/callback",
  };

  test("a same-origin 308 to a trailing-slash path registers once", async () => {
    const seen = serve({
      [REG]: redirect(`${REG}/`, 308),
      [`${REG}/`]: (init) => {
        const sent = JSON.parse(String(init?.body)) as { client_name?: string };
        return sent.client_name === "FES AI"
          ? Response.json({ client_id: "client-1" })
          : new Response("bad", { status: 400 });
      },
    });
    const client = await registerClient(registerArgs);
    expect(client.clientId).toBe("client-1");
    expect(seen).toEqual([
      { url: REG, redirect: "manual" },
      { url: `${REG}/`, redirect: "manual" },
    ]);
  });

  test("a cross-origin 307 to a public host is refused, not re-posted", async () => {
    const seen = serve({
      [REG]: redirect("https://other.example.org/register", 307),
      "https://other.example.org/register": () => Response.json({ client_id: "client-1" }),
    });
    await expect(registerClient(registerArgs)).rejects.toThrow(/redirected \(HTTP 307\)/);
    expect(seen.map((s) => s.url)).toEqual([REG]);
  });

  for (const status of [301, 302, 303]) {
    test(`a same-origin ${status} is refused`, async () => {
      const seen = serve({
        [REG]: redirect(`${REG}/`, status),
        [`${REG}/`]: () => Response.json({ client_id: "client-1" }),
      });
      await expect(registerClient(registerArgs)).rejects.toThrow(
        new RegExp(`redirected \\(HTTP ${status}\\)`),
      );
      expect(seen.map((s) => s.url)).toEqual([REG]);
    });
  }

  test("four same-origin 307 hops are refused; three still register", async () => {
    const chain = (hops: number) => {
      const routes: Record<string, Route> = {};
      for (let i = 0; i < hops; i += 1) {
        routes[i === 0 ? REG : `${REG}/h${i}`] = redirect(`${REG}/h${i + 1}`, 307);
      }
      routes[`${REG}/h${hops}`] = () => Response.json({ client_id: "client-1" });
      return routes;
    };
    const longSeen = serve(chain(4));
    await expect(registerClient(registerArgs)).rejects.toThrow(/redirected \(HTTP 307\)/);
    expect(longSeen.some((s) => s.url === `${REG}/h4`)).toBe(false);
    serve(chain(3));
    expect((await registerClient(registerArgs)).clientId).toBe("client-1");
  });

  test("registration still works without a redirect", async () => {
    serve({
      "https://auth.example.com/register": () => Response.json({ client_id: "client-1" }),
    });
    const client = await registerClient({
      registrationEndpoint: "https://auth.example.com/register",
      redirectUri: "https://app.example.com/mcp/oauth/callback",
    });
    expect(client.clientId).toBe("client-1");
  });

  test("a token answer over the cap is refused unread", async () => {
    serve({
      "https://auth.example.com/token": () =>
        new Response("{}", { headers: { "content-length": String(2 * 1024 * 1024) } }),
    });
    await expect(
      exchangeCode({
        tokenEndpoint: "https://auth.example.com/token",
        clientId: "client-1",
        code: "code-1",
        codeVerifier: "verifier",
        redirectUri: "https://app.example.com/mcp/oauth/callback",
      }),
    ).rejects.toThrow(/too large/);
  });
});
