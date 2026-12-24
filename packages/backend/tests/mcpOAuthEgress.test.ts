import { afterEach, describe, expect, test } from "bun:test";

import { discoverAuthServer, exchangeCode, registerClient } from "../convex/inference/mcpOAuth";

/* OAuth discovery, client registration and the token request fetch URLs a
   server chose. fetch never follows their redirects: discovery follows up
   to three by hand, re-checking each hop as a public https host, and
   registration and token requests refuse any redirect. Every answer is read
   with a byte cap. Nothing here touches the network. */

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
