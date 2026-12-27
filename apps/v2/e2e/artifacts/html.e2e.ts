import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import { ARTIFACT_IFRAME_SANDBOX, buildHtmlSrcDoc, buildSandboxedPreviewPage } from "../../lib/html-frame";

const ELSEWHERE = "https://elsewhere.invalid";

/** Counts what is asked of another site, and answers it. */
async function watchElsewhere(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.context().route(`${ELSEWHERE}/**`, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ body: "Another page", headers: { "Access-Control-Allow-Origin": "*" } });
  });
  return asked;
}

/** Shows an artifact on a real page the way HtmlFrameView does, and collects
 *  the sites its frame names. No signed-out page has one on it. */
async function show(page: Page, html: string): Promise<{ artifact: FrameLocator; blocked: () => Promise<string[]> }> {
  await page.goto("/about");
  await page.evaluate(
    ({ srcdoc, sandbox }) => {
      const frame = document.createElement("iframe");
      frame.title = "Artifact";
      frame.setAttribute("sandbox", sandbox);
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:9999;background:white";
      frame.srcdoc = srcdoc;
      const blocked: string[] = Object.assign(window, { blocked: [] }).blocked;
      window.addEventListener("message", ({ source, data }) => {
        if (source === frame.contentWindow && data.type === "whirl-html-blocked") blocked.push(data.site);
      });
      document.body.append(frame);
    },
    { srcdoc: buildHtmlSrcDoc(html, { dark: false, fill: true }), sandbox: ARTIFACT_IFRAME_SANDBOX },
  );
  return {
    artifact: page.frameLocator('iframe[title="Artifact"]'),
    blocked: () => page.evaluate(() => (window as unknown as { blocked: string[] }).blocked),
  };
}

const NEEDS_ANOTHER_SITE = `
  <h1>Compressor hours</h1>
  <img alt="Logo" src="${ELSEWHERE}/logo.png">
  <style>@import url("${ELSEWHERE}/style.css"); h1 { color: rgb(1, 2, 3); }</style>
  <script src="${ELSEWHERE}/chart.js"></script>
  <p id="total"></p>
  <script>
    document.querySelector("#total").textContent = "Total " + (2 + 3);
    fetch("${ELSEWHERE}/data.json").catch(function(){});
  </script>`;

test("an artifact shows without what it asks another site for, and names the site once", async ({ page }) => {
  const asked = await watchElsewhere(page);
  const { artifact, blocked } = await show(page, NEEDS_ANOTHER_SITE);

  await expect(artifact.getByRole("heading", { name: "Compressor hours" })).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(artifact.getByText("Total 5")).toBeVisible();
  await expect.poll(blocked).toEqual(["elsewhere.invalid"]);
  expect(asked).toEqual([]);
});

test("an artifact makes no peer connections", async ({ page }) => {
  const { artifact } = await show(page, `<p id="peers"></p><script>peers.textContent = "Peers: " + typeof RTCPeerConnection;</script>`);
  await expect(artifact.getByText("Peers: undefined")).toBeVisible();
});

test("a link moves within the artifact or does nothing", async ({ page }) => {
  const asked = await watchElsewhere(page);
  const { artifact, blocked } = await show(
    page,
    `<a href="#parts">Parts</a> <a href="${ELSEWHERE}/manual">Manual</a> <a href="">Home</a>
     <a href="#parts" id="tab">Open tab</a><p id="shown"></p>
     <script>tab.addEventListener("click", function(e){ e.preventDefault(); shown.textContent = "Tab open"; });</script>
     <div style="height: 3000px"></div><h2 id="parts">Parts list</h2>`,
  );

  await artifact.getByRole("link", { name: "Manual" }).click();
  await expect.poll(blocked).toEqual(["elsewhere.invalid"]);
  await artifact.getByRole("link", { name: "Home" }).click();
  await artifact.getByRole("link", { name: "Open tab" }).click();
  await expect(artifact.getByText("Tab open")).toBeVisible();
  await expect(artifact.getByRole("heading", { name: "Parts list" })).not.toBeInViewport();

  await artifact.getByRole("link", { name: "Parts", exact: true }).click();
  await expect(artifact.getByRole("heading", { name: "Parts list" })).toBeInViewport();
  expect(asked).toEqual([]);
});

test("in a tab of its own, the artifact shows the line itself", async ({ page }) => {
  const asked = await watchElsewhere(page);
  await page.goto("/about");
  const opened = page.waitForEvent("popup");
  await page.evaluate(
    (html) => void window.open(URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }))),
    buildSandboxedPreviewPage(`${NEEDS_ANOTHER_SITE}<a href="${ELSEWHERE}/manual">Manual</a>`, "Hours", { dark: false }),
  );
  const artifact = (await opened).frameLocator("iframe");

  await artifact.getByRole("link", { name: "Manual" }).click();
  await expect(artifact.getByText("Total 5")).toBeVisible();
  await expect(artifact.getByText("Blocked content from other sites: elsewhere.invalid", { exact: true })).toBeVisible();
  expect(asked).toEqual([]);
});
