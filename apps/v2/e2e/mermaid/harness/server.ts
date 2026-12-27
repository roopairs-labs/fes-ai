/* A small server for the diagram browser tests: the real /mermaid-frame
   route handler, the real runtime bundle and the real MermaidDiagram
   component, with nothing else of the app around them (no Next, no Clerk, no
   Convex, so no keys).

   bun e2e/mermaid/harness/server.ts            (from apps/v2; HARNESS_PORT, default 4517)

   /                    the page: host.tsx with the app's CSS classes left bare
   /mermaid-frame       app/mermaid-frame/route.ts, answering this request
   /mermaid-runtime.js  public/mermaid-runtime.js (scripts/build-mermaid-runtime.mjs)
   /probe/<name>        a 1x1 PNG; every request for it is recorded
   /probe-hits          the recorded names, as JSON; DELETE clears them */

import path from "node:path";

import { GET as mermaidFrame } from "../../../app/mermaid-frame/route";

const appRoot = path.resolve(import.meta.dirname, "../../..");
const port = Number(process.env.HARNESS_PORT ?? 4517);

const PIXEL = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (char) => char.charCodeAt(0),
);

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Diagram harness</title>
<style>
  html { font-family: ui-sans-serif, system-ui, sans-serif; }
  html.dark { background: #22211c; color: #f5f4ef; }
  body { margin: 0; padding: 16px; max-width: 720px; }
  section > div > div:last-child { display: flex; justify-content: center; overflow-x: auto; padding: 16px; }
  section svg { height: auto; max-width: 100%; }
</style>
</head>
<body>
<div id="root"></div>
<script src="/host.js"></script>
</body>
</html>`;

async function buildHost(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, "host.tsx")],
    target: "browser",
    format: "iife",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_SITE_URL": '""',
      "process.env.NEXT_PUBLIC_CONVEX_URL": '""',
      "process.env.NEXT_PUBLIC_CONVEX_SITE_URL": '""',
    },
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("diagram harness: the page bundle failed to build");
  }
  return result.outputs[0].text();
}

const runtime = Bun.file(path.join(appRoot, "public", "mermaid-runtime.js"));
if (!(await runtime.exists())) {
  throw new Error("diagram harness: public/mermaid-runtime.js is missing; run `bun run build:runtime` in apps/v2");
}

const host = await buildHost();
const probeHits: string[] = [];

const server = Bun.serve({
  port,
  hostname: "0.0.0.0",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/host.js") {
      return new Response(host, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    }
    if (url.pathname === "/mermaid-frame") return mermaidFrame(request);
    if (url.pathname === "/mermaid-runtime.js") {
      return new Response(runtime, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    }
    if (url.pathname.startsWith("/probe/")) {
      probeHits.push(url.pathname.slice("/probe/".length));
      return new Response(PIXEL, { headers: { "Content-Type": "image/png", "Access-Control-Allow-Origin": "*" } });
    }
    if (url.pathname === "/probe-hits") {
      if (request.method === "DELETE") probeHits.length = 0;
      return Response.json(probeHits);
    }
    return new Response("Not found", { status: 404 });
  },
});

console.log(`diagram harness: http://127.0.0.1:${server.port}`);
