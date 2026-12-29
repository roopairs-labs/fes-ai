import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName, type FunctionReturnType } from "convex/server";

import { expect, test } from "./support/fixtures";
import { visitSignedOut } from "./support/signed-out";

/* What people are told about AI plans before they have an account: a line at
   sign-up and a page. Both follow the switch, so half of this runs with it off
   and half with it on. */

const ON = process.env.E2E_AI_PLANS === "on";
const PATH = "/about/paying-for-ai";

const signUpLine = (page: Page) => page.getByText("You can use your own", { exact: false });
const menuLink = (page: Page) =>
  page.getByRole("navigation", { name: "About FES AI" }).getByRole("link", { name: "Paying for AI" });
const create = (page: Page) => page.getByRole("button", { name: "Create account" });

/* The pages that were built are checked again once a minute, so one built
   before the switch changed takes up to that long to follow. */
async function onceRebuilt(page: Page, path: string, check: () => Promise<unknown>) {
  await expect(async () => {
    await page.goto(path);
    await check();
  }).toPass({ timeout: 90_000, intervals: [1_000, 5_000] });
}

const sitemapListsIt = async (page: Page) => (await (await page.request.get("/sitemap.xml")).text()).includes(PATH);

/** Nothing on the page is wider than the window. */
const fitsAcross = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector("main")!.parentElement!.parentElement!;
    return scroller.scrollWidth <= scroller.clientWidth;
  });

test.describe.configure({ timeout: 150_000 });

test.describe("with AI plans off", () => {
  test.skip(ON, "Plans are on in this run.");

  test("sign-up says nothing about plans", async ({ page }) => {
    await onceRebuilt(page, "/sign-up", async () => {
      await expect(create(page)).toBeVisible();
      await expect(signUpLine(page)).toBeHidden({ timeout: 1_000 });
    });
    await expect(page.locator(`a[href="${PATH}"]`)).toHaveCount(0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(colorScheme, () => {
      test.use({ colorScheme });

      test("the page is the same 404 as any address the app doesn't have", async ({ page }) => {
        const shown = async (path: string) => {
          const response = await page.goto(path);
          await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
          return {
            status: response!.status(),
            title: await page.title(),
            text: await page.locator("body").innerText(),
            theme: await page.evaluate(() => [
              document.documentElement.className,
              getComputedStyle(document.querySelector("main")!).backgroundColor,
            ]),
          };
        };
        const missing = await shown("/about/nothing-here");
        expect(missing.status).toBe(404);
        expect(await shown(PATH)).toEqual(missing);
      });
    });
  }

  test("neither the menu nor the sitemap leads to it", async ({ page }) => {
    for (const path of ["/about", "/connect"]) {
      await onceRebuilt(page, path, async () => {
        await expect(page.getByRole("navigation", { name: "About FES AI" })).toBeVisible();
        await expect(menuLink(page)).toBeHidden({ timeout: 1_000 });
      });
    }
    await expect.poll(() => sitemapListsIt(page), { timeout: 90_000 }).toBe(false);
  });
});

test.describe("with AI plans on", () => {
  test.skip(!ON, "Needs E2E_AI_PLANS=on.");

  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [375, 1280]) {
      test.describe(`${colorScheme} at ${width}`, () => {
        test.use({ colorScheme, viewport: { width, height: 800 } });

        test("sign-up has one line, there from the start, and its page opens in a new tab", async ({ page, context }) => {
          await onceRebuilt(page, "/sign-up", () => expect(signUpLine(page)).toBeVisible({ timeout: 2_000 }));
          await page.reload();
          await expect(create(page)).toBeVisible();
          /* There as the form comes up, not after it. */
          expect(await signUpLine(page).isVisible()).toBe(true);
          await expect(signUpLine(page)).toContainText(
            "You can use your own ChatGPT, Grok or Claude plan. It's a gray area, and Anthropic's terms don't allow it for Claude.",
          );
          await expect(page.getByRole("checkbox")).toHaveCount(0);

          await page.getByRole("textbox", { name: "Email" }).fill("dana@example.com");
          const link = page.getByRole("link", { name: "How it works (opens in a new tab)" });
          await page.getByRole("button", { name: "Sign in" }).focus();
          /* Safari leaves links out of the Tab order unless Option is held. */
          await page.keyboard.press(test.info().project.name === "webkit" ? "Alt+Tab" : "Tab");
          await expect(link).toBeFocused();
          const [tab] = await Promise.all([context.waitForEvent("page"), page.keyboard.press("Enter")]);
          await expect(tab.getByRole("heading", { level: 1, name: "Paying for AI" })).toBeVisible();
          await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("dana@example.com");
        });

        test("the page explains it, fits, and is in the menu", async ({ page }) => {
          const response = await page.goto(PATH);
          expect(response!.status()).toBe(200);
          await expect(page).toHaveTitle("Paying for AI · FES AI");
          for (const name of [
            "FES AI's own models",
            "Your own AI plan",
            "Your own API key",
            "What we store",
            "Before you connect a plan",
            "How to disconnect",
          ]) {
            await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
          }
          await expect(page.getByRole("heading", { level: 3 })).toHaveText(["ChatGPT", "Grok", "Claude"]);
          /* Billing is off here, as in production. */
          await expect(page.getByRole("main")).not.toContainText("credits");
          await expect(menuLink(page)).toHaveAttribute("aria-current", "page");
          await expect(menuLink(page)).toBeVisible();
          expect(await fitsAcross(page)).toBe(true);
        });
      });
    }
  }

  test("the menu and the sitemap lead to it", async ({ page }) => {
    for (const path of ["/about", "/connect"]) {
      await onceRebuilt(page, path, () => expect(menuLink(page)).toBeVisible({ timeout: 2_000 }));
    }
    await menuLink(page).click();
    await expect(page).toHaveURL(PATH);
    await expect.poll(() => sitemapListsIt(page), { timeout: 90_000 }).toBe(true);
  });

  test("the sign-up dialog on the home page has the line as it opens", async ({ page }) => {
    await page.goto("/");
    const opener = page.getByRole("button", { name: "Request beta access", exact: true });
    await opener.waitFor();
    await page.waitForLoadState("networkidle");
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Create account" })).toBeVisible();
    expect(await signUpLine(dialog.page()).isVisible()).toBe(true);
  });

  test("so does sign-up from an invite", async ({ page }) => {
    const invite: FunctionReturnType<typeof api.membership.invites.preview> = {
      workspaceName: "Acme Kitchens",
      inviterName: "Olive Owner",
      email: "dana@example.com",
      role: "member",
      status: "valid",
      emailProven: true,
      viewer: "signed_out",
    };
    await visitSignedOut(page, {
      [getFunctionName(api.membership.invites.preview)]: invite,
      [getFunctionName(api.features.get)]: { billing: false, aiPlans: ["chatgpt"] },
    });
    await page.goto(`/invite/${"sample_invite_".padEnd(43, "x")}`);
    await expect(create(page)).toBeVisible();
    await expect(signUpLine(page)).toContainText("You can use your own ChatGPT plan. It's a gray area.");
  });

  test("when the question fails, the dialog has no line and the form still works", async ({ page }) => {
    await visitSignedOut(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Request beta access", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Create account" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Email" }).fill("dana@example.com");
    await expect(dialog.getByRole("textbox", { name: "Email" })).toHaveValue("dana@example.com");
    await expect(signUpLine(page)).toBeHidden();
  });

  test("the notice before connecting links to the page, and keeps its words", async ({ page, context, signIn }) => {
    await signIn();
    await page.goto("/settings/models");
    await page.getByRole("button", { name: "Connect ChatGPT" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect your ChatGPT plan" });
    await expect(dialog.getByRole("checkbox")).toBeFocused();
    const link = dialog.getByRole("link", { name: "How paying for AI works (opens in a new tab)" });
    const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(tab.getByRole("heading", { level: 1, name: "Paying for AI" })).toBeVisible();
    await expect(dialog).toBeVisible();
  });
});
