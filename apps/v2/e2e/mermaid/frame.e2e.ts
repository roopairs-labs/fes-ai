import { expect, test } from "@playwright/test";

import {
  MERMAID_FRAME_PATH,
  MERMAID_FRAME_SANDBOX,
  MERMAID_RUNTIME_PATH,
  type MermaidRenderRequest,
} from "../../lib/mermaid-frame";

const REQUEST: MermaidRenderRequest = {
  type: "whirl-mermaid-render",
  id: 0,
  code: "flowchart LR\n  A --> B",
  dark: false,
};

test("the diagram frame loads no script after its own, and still draws", async ({ page }) => {
  // No signed-out page has a diagram on it, so this borrows a plain one.
  await page.goto("/robots.txt");
  await page.evaluate(
    ({ path, sandbox }) =>
      new Promise<void>((resolve) => {
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", sandbox);
        frame.src = path;
        window.addEventListener("message", ({ data }) => {
          if (data.type === "whirl-mermaid-ready") resolve();
        });
        document.body.append(frame);
      }),
    { path: MERMAID_FRAME_PATH, sandbox: MERMAID_FRAME_SANDBOX },
  );

  const outcome = await page.frames()[1].evaluate(
    (src) =>
      new Promise<string>((resolve) => {
        const script = document.createElement("script");
        script.nonce = document.querySelector("script")?.nonce;
        script.src = src;
        script.onload = () => resolve("loaded");
        script.onerror = () => resolve("refused");
        document.body.append(script);
      }),
    MERMAID_RUNTIME_PATH,
  );
  expect(outcome).toBe("refused");

  const svg = await page.evaluate(
    (request) =>
      new Promise<string | null>((resolve) => {
        window.addEventListener("message", ({ data }) => {
          if (data.type === "whirl-mermaid-result") resolve(data.svg);
        });
        window.frames[0].postMessage(request, "*");
      }),
    REQUEST,
  );
  expect(svg).toContain("<svg");
});
