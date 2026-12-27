import { expect, test, type FrameLocator, type Page } from "@playwright/test";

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
