/* The document Mermaid draws in, with no network (lib/mermaid-frame.ts). */

import { randomBytes } from "node:crypto";

import { mermaidFrameCsp, mermaidFrameShell } from "@/lib/mermaid-frame";

export function GET() {
  const nonce = randomBytes(16).toString("base64");
  return new Response(mermaidFrameShell(nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": mermaidFrameCsp(nonce),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // A nonce is for one response, so nothing may replay this one.
      "Cache-Control": "no-store",
    },
  });
}
