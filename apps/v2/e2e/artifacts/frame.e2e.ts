import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import { whirlThemeTokens } from "../../lib/html-frame";
import { baseURL, OUTSIDE_URL } from "../support/server";

const ELSEWHERE = "https://elsewhere.invalid/";

/** Opens an artifact on a real page the way the app does: compiled here,
 *  posted into the sandboxed frame. No signed-out page has one on it. */
async function open(page: Page, element: string): Promise<FrameLocator> {
  await page.goto("/about");
  await page.evaluate(
    (code) =>
      new Promise<void>((resolve) => {
        const frame = document.createElement("iframe");
        frame.title = "Artifact";
        frame.setAttribute("sandbox", "allow-scripts allow-pointer-lock");
        frame.style.cssText = "position:fixed;inset:0;z-index:9999;background:white";
        frame.src = "/artifact-frame";
        window.addEventListener("message", ({ source, data }) => {
          if (source !== frame.contentWindow || data.type !== "whirl-artifact-ready") return;
          frame.contentWindow?.postMessage({ type: "whirl-artifact-code", code }, "*");
          resolve();
        });
        document.body.append(frame);
      }),
    `const { createElement } = require("react"); module.exports.default = () => ${element};`,
  );
  return page.frameLocator('iframe[title="Artifact"]');
}

test("a link out of the artifact leaves it in place", async ({ page }) => {
  await page.route(`${ELSEWHERE}**`, (route) => route.fulfill({ body: "Another page" }));
  const links = { Manual: ELSEWHERE, Nowhere: "", Email: "mailto:parts@elsewhere.invalid" };
  const artifact = await open(
    page,
    `createElement("p", null, Object.entries(${JSON.stringify(links)}).map(([name, href]) =>
      createElement("a", { key: name, href, style: { margin: 8 } }, name)))`,
  );

  for (const name of Object.keys(links)) {
    await artifact.getByRole("link", { name }).click();
    await page.waitForTimeout(300);
    await expect(artifact.getByRole("link", { name })).toBeVisible();
  }
  await artifact.getByRole("link", { name: "Manual" }).click({ button: "middle" });
  await page.waitForTimeout(300);
  await expect(artifact.getByRole("link", { name: "Manual" })).toBeVisible();
});

test("an artifact makes no peer connections", async ({ page }) => {
  const artifact = await open(page, `createElement("p", null, "Peers: ", typeof RTCPeerConnection)`);
  await expect(artifact.getByText("Peers: undefined")).toBeVisible();
});

test("a frame goes only where the page lets it", async ({ page }) => {
  const opened = new Promise<string>((resolve) =>
    page.route(`${ELSEWHERE}**`, (route) => {
      resolve("opened");
      return route.fulfill({ body: "Another page" });
    }),
  );
  const artifact = await open(
    page,
    `createElement("button", { onClick: () => { location.href = "${ELSEWHERE}"; } }, "Go")`,
  );
  const refused = page.evaluate(
    () =>
      new Promise<string>((resolve) =>
        document.addEventListener("securitypolicyviolation", (event) =>
          resolve(`refused by ${event.effectiveDirective}`),
        ),
      ),
  );

  await artifact.getByRole("button", { name: "Go" }).click();
  expect(await Promise.race([opened, refused])).toBe("refused by frame-src");
});

test("one of our pages opens in a frame on our own pages only", async ({ page }) => {
  const frameAbout = () =>
    page.evaluate((src) => {
      const frame = document.createElement("iframe");
      frame.src = src;
      document.body.append(frame);
    }, `${baseURL}/about`);

  await page.goto("/connect");
  await frameAbout();
  await expect(page.frameLocator("iframe").getByRole("heading").first()).toBeVisible();

  // Another port on this machine: Chromium keeps an outside site off a local
  // address by itself, with or without our rule.
  await page.goto(OUTSIDE_URL);
  const refused = page.waitForEvent("console", {
    predicate: (message) => message.text().includes("frame-ancestors"),
    timeout: 5_000,
  });
  await frameAbout();
  await refused;
});

test("a frame opens when the session has gone stale", async ({ request }) => {
  const statusOf = async (path: string) => {
    const response = await request.get(path, {
      headers: { "Sec-Fetch-Dest": "iframe", Cookie: "__client_uat=1" },
      maxRedirects: 0,
    });
    return response.status();
  };
  expect(await statusOf("/artifact-frame")).toBe(200);
  expect(await statusOf("/mermaid-frame")).toBe(200);
  // Those two only: an address that starts the same way still stops at Clerk.
  expect(await statusOf("/artifact-frame-x")).toBe(307);
  expect(await statusOf("/mermaid-frame/x")).toBe(307);
});

test("in dark mode, what is behind an artifact shows through", async ({ page }) => {
  const artifact = await open(page, `createElement("p", null, "Hours")`);
  await page.evaluate((tokens) => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Artifact"]')!;
    frame.style.background = "rgb(38, 37, 31)";
    frame.contentWindow!.postMessage({ type: "whirl-artifact-theme", dark: true, tokens }, "*");
  }, whirlThemeTokens(true));
  await expect(artifact.locator("html")).toHaveClass("dark");
  await expect(artifact.getByText("Hours")).toBeVisible();

  const color = async () => {
    const png = await page.screenshot({ clip: { x: 200, y: 100, width: 1, height: 1 } });
    return page.evaluate(async (data) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${data}`;
      await picture.decode();
      const canvas = document.createElement("canvas").getContext("2d")!;
      canvas.drawImage(picture, 0, 0);
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, png.toString("base64"));
  };
  await expect.poll(color).toEqual([38, 37, 31]);
  /* The browser's own scrollbar would be white. */
  await expect(artifact.locator("html")).not.toHaveCSS("scrollbar-color", "auto");
});
