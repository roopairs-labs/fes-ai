import type { Page, Route } from "@playwright/test";

/** Hands `handle` every script and stylesheet the page at `address` asks for
 *  later than its own HTML does. */
export async function onLateCode(page: Page, address: string, handle: (route: Route) => Promise<void>) {
  const html = await (await page.request.get(address)).text();
  await page.route("**/_next/static/**", (route) =>
    html.includes(new URL(route.request().url()).pathname) ? route.continue() : handle(route),
  );
}
