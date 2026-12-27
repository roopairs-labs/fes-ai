import { expect, test } from "@playwright/test";

/* Connectors and Integrations left Settings for the Integrations page. The
   store's skills and the Team page went the other way. Bookmarks, shared
   links and a vendor's sign-in page still hold the old addresses. */

const MOVED = {
  "/settings/connectors": "/integrations",
  "/settings/integrations": "/integrations",
  "/settings?section=mcp-servers": "/integrations?section=mcp-servers",
  "/integrations?s=skill-id": "/settings/skills?s=skill-id",
  "/team": "/settings/members",
};

for (const [from, to] of Object.entries(MOVED)) {
  test(`${from} leads to ${to}`, async ({ request }) => {
    const response = await request.get(from, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    expect(response.headers().location).toBe(to);
  });
}

/* Vendors have these on file, so they have to answer where they are. */
for (const path of ["/connect", "/connectors/verify?session_uri=abc", "/settings", "/integrations"]) {
  test(`${path} stays where it is`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
  });
}
