/* The document Mermaid draws in, with no network (lib/mermaid-frame.ts). */

import { MERMAID_FRAME_CSP, MERMAID_FRAME_SHELL } from "@/lib/mermaid-frame";

export function GET() {
  return new Response(MERMAID_FRAME_SHELL, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": MERMAID_FRAME_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
