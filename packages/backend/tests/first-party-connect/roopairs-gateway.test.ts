import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  buildAuthorizationUrl,
  codeChallengeS256,
  discoverAndRegister,
  discoverAuthServer,
} from "../../convex/inference/mcpOAuth";
import gateway from "./roopairs-gateway.json";

/* The app's own connect code, run against the sign-in documents the Roopairs
   gateway publishes (docs/fes/cloud/first-party-mcps.md). The documents are
   recorded. The registration answer is made up, because FES AI has never been
   registered there. Nothing here touches the network. */

const CALLBACK = "https://fes-ai.example/mcp/oauth/callback";
const documents: Record<string, unknown> = gateway.documents;
const resource = gateway.documents["https://mcp.roopairs.com/.well-known/oauth-protected-resource/mcp"];
const signIn = gateway.documents["https://mcp.roopairs.com/.well-known/oauth-authorization-server"];

const originalFetch = globalThis.fetch;
let registration: Record<string, unknown> | undefined;

beforeEach(() => {
  registration = undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url in documents) return Response.json(documents[url]);
    if (url === signIn.registration_endpoint && init?.method === "POST") {
      registration = JSON.parse(String(init.body));
      return Response.json({ ...registration, client_id: "made-up-client" }, { status: 201 });
    }
    if (url === gateway.mcpUrl) {
      return new Response(null, {
        status: gateway.challenge.status,
        headers: { "www-authenticate": gateway.challenge["www-authenticate"] },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const connect = () => discoverAndRegister({ mcpUrl: gateway.mcpUrl, redirectUri: CALLBACK });

describe("connecting the Roopairs gateway", () => {
  test("Connect finds the gateway's sign-in from its address alone", async () => {
    expect(await discoverAuthServer(gateway.mcpUrl)).toEqual({
      issuer: signIn.issuer,
      returnsIssuer: signIn.authorization_response_iss_parameter_supported,
      authorizationEndpoint: signIn.authorization_endpoint,
      tokenEndpoint: signIn.token_endpoint,
      registrationEndpoint: signIn.registration_endpoint,
      revocationEndpoint: signIn.revocation_endpoint,
      scopesSupported: signIn.scopes_supported,
      resource: gateway.mcpUrl,
    });
  });

  test("the registration only asks for what the gateway says it supports", async () => {
    await connect();
    expect(registration).toMatchObject({ client_name: "FES AI", redirect_uris: [CALLBACK] });
    const sent = registration as {
      token_endpoint_auth_method: string;
      grant_types: string[];
      response_types: string[];
      scope: string;
    };
    expect(signIn.token_endpoint_auth_methods_supported).toContain(sent.token_endpoint_auth_method);
    expect(signIn.grant_types_supported).toEqual(expect.arrayContaining(sent.grant_types));
    expect(signIn.response_types_supported).toEqual(expect.arrayContaining(sent.response_types));
    expect(signIn.scopes_supported).toEqual(expect.arrayContaining(sent.scope.split(" ")));
  });

  test("the sign-in link is tied to the gateway and uses a challenge it accepts", async () => {
    const { meta, client } = await connect();
    const link = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: meta.authorizationEndpoint,
        clientId: client.clientId,
        redirectUri: CALLBACK,
        scope: client.scope,
        state: "state",
        codeChallenge: await codeChallengeS256("verifier"),
        resource: meta.resource,
      }),
    );
    expect(link.origin + link.pathname).toBe(signIn.authorization_endpoint);
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "made-up-client",
      redirect_uri: CALLBACK,
      state: "state",
      code_challenge: await codeChallengeS256("verifier"),
    });
    expect(link.searchParams.get("resource")).toBe(resource.resource);
    expect(signIn.protected_resources).toContain(link.searchParams.get("resource")!);
    expect(signIn.code_challenge_methods_supported).toContain(
      link.searchParams.get("code_challenge_method")!,
    );
  });
});
