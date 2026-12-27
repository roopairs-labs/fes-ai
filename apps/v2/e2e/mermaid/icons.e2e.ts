import { expect, test, type Page } from "@playwright/test";

import {
  MERMAID_FRAME_PATH,
  MERMAID_FRAME_SANDBOX,
  type MermaidRenderRequest,
} from "../../lib/mermaid-frame";
import { sanitizeMermaidSvg } from "../../lib/mermaid-safety";

const ICONS = `architecture-beta
  service controller(server)[Controller]
  service logs(database)[Logs]
  service unknown(logos:aws-lambda)[Not registered]
  controller:R -- L:logs
  logs:R -- L:unknown`;

/** Shows a diagram the way the app does: drawn in the sandboxed frame, then
 *  scrubbed. No signed-out page has a diagram on it, so this borrows a plain
 *  one. */
async function show(page: Page, code: string, dark: boolean): Promise<void> {
  await page.goto("/robots.txt");
  const request: MermaidRenderRequest = { type: "whirl-mermaid-render", id: 0, code, dark };
  const svg = await page.evaluate(
    ({ path, sandbox, request }) =>
      new Promise<string | null>((resolve) => {
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", sandbox);
        frame.src = path;
        window.addEventListener("message", ({ source, data }) => {
          if (source !== frame.contentWindow) return;
          if (data.type === "whirl-mermaid-ready") frame.contentWindow?.postMessage(request, "*");
          else resolve(data.svg);
        });
        document.body.append(frame);
      }),
    { path: MERMAID_FRAME_PATH, sandbox: MERMAID_FRAME_SANDBOX, request },
  );
  await page.setContent(sanitizeMermaidSvg(svg ?? "", []));
}

for (const theme of ["light", "dark"]) {
  test(`architecture icons keep their colors, ${theme}`, async ({ page }) => {
    await show(page, ICONS, theme === "dark");

    const backgrounds = page.locator('svg svg rect[width="80"]');
    await expect(backgrounds).toHaveCount(3);
    for (const background of await backgrounds.all()) {
      await expect(background).toHaveCSS("fill", "rgb(8, 126, 191)");
    }
    await expect(page.locator("svg svg ellipse")).toHaveCSS("stroke", "rgb(255, 255, 255)");
    await expect(page.locator("svg svg text")).toHaveCSS("fill", "rgb(255, 255, 255)");
  });
}
