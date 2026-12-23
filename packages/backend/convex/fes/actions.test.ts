/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("opening a profile forwards the whole contract-length slug", async () => {
  vi.stubEnv("FES_DIRECTORY_MCP_URL", "https://directory.example.invalid/mcp/fes");
  const slug = "service-company-".repeat(12).slice(0, 190);
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
      if (body.method !== "tools/call") return new Response(null, { status: 202 });
      asked.push(body.params.arguments.slug);
      return Response.json({
        jsonrpc: "2.0",
        id: 2,
        result: { structuredContent: { company: { slug, name: "Fixture Service Co" } } },
      });
    }),
  );

  const t = convexTest(schema, modules);
  await t.withIdentity(alice).action(api.fes.actions.getCompany, { slug });
  expect(asked).toEqual([slug]);
});
