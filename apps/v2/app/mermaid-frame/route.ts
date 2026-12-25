/* The document Mermaid draws in, with no network (lib/mermaid-frame.ts). */

import { frameOrigin } from "@/lib/frame-origin";
import { MERMAID_FRAME_SHELL, mermaidFrameCsp } from "@/lib/mermaid-frame";

export function GET(request: Request) {
  return new Response(MERMAID_FRAME_SHELL, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": mermaidFrameCsp(frameOrigin(request)),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
