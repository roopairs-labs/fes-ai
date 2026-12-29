import type { BrowserContext, Page, Request } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { expect, test as base } from "./support/fixtures";
import type { PassOptions } from "./support/host-app";
import type { Person } from "./support/people";
import { baseURL, OUTSIDE_URL } from "./support/server";

/* Opening FES AI from Acme Jobs, an app of its own (support/host-app.ts). The
   page, our server, the backend and the database are the real ones. Clerk isn't:
   its stand-in takes each ticket once, and none while someone is signed in. */

const DANA = { firstName: "Dana", lastName: "Ortiz" };
const OMAR = { firstName: "Omar", lastName: "Haddad" };
const REFUSED = "That sign-in didn't work";

const test = base.extend<{
  /** Has a seat, and an account at Acme Jobs that is linked to it. */
  dana: Person;
  makePass: (options: PassOptions) => Promise<string>;
}>({
  dana: async ({ addPerson, request }, provide) => {
    const dana = await addPerson(DANA);
    const linked = await request.post(`${OUTSIDE_URL}/host-app/links`, { data: { hostUserId: `acme-${dana.id}`, userId: dana.id } });
    expect(linked.ok()).toBe(true);
    await provide(dana);
  },
  makePass: async ({ request }, provide) => {
    await provide(async (data) => (await request.post(`${OUTSIDE_URL}/host-app/passes`, { data })).text());
  },
});

const acmeUser = ({ id }: Person) => `acme-${id}`;
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const menuOf = (page: Page, { firstName, lastName }: typeof DANA) =>
  page.getByRole("button", { name: new RegExp(`${firstName} ${lastName}`) });

/** Opens Acme Jobs, with a pass that is ready to send. */
async function atAcme(page: Page, person: Person, pass?: string) {
  await page.goto(`${OUTSIDE_URL}/host-app?${new URLSearchParams(pass ? { pass } : { sub: acmeUser(person) })}`);
}

async function expectSignedIn(page: Page, person: typeof DANA) {
  await expect(page).toHaveURL(baseURL + "/");
  /* A phone's home page doesn't say who is signed in. */
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(menuOf(page, person)).toBeVisible();
  if (size) await page.setViewportSize(size);
}

const ticketsIn = async (context: BrowserContext) =>
  (await context.cookies(baseURL)).filter(({ name }) => name.endsWith("fes_host_sign_in"));

test("one press at Acme Jobs signs in the linked person", async ({ context, dana, page }) => {
  await atAcme(page, dana);
  await press(page, "Open FES AI");
  await expectSignedIn(page, DANA);
  expect(await ticketsIn(context)).toEqual([]);
});

test("the pass and the ticket are in no address, page, storage or request but their own", async ({ context, dana, makePass, page }) => {
  const pass = await makePass({ sub: acmeUser(dana) });
  const requests: Request[] = [];
  const logs: string[] = [];
  page.on("request", (request) => requests.push(request));
  page.on("console", (message) => logs.push(message.text()));
  /* The address the test itself opens has the pass in it. Acme's page doesn't. */
  await page.route(`${OUTSIDE_URL}/host-app`, async (route) =>
    route.fulfill({ response: await context.request.get(`${OUTSIDE_URL}/host-app?pass=${pass}`) }),
  );
  await page.goto(`${OUTSIDE_URL}/host-app`);
  await press(page, "Open FES AI");
  await expectSignedIn(page, DANA);

  const carriers = [];
  for (const request of requests) {
    const headers = JSON.stringify(await request.allHeaders());
    for (const secret of [pass, "ticket-"]) {
      expect(request.url()).not.toContain(secret);
      expect((await request.headerValue("referer")) ?? "").not.toContain(secret);
    }
    if (request.postData()?.includes(pass)) carriers.push(new URL(request.url()).pathname);
    expect(headers).not.toContain(pass);
  }
  expect(carriers).toEqual(["/host-sign-in"]);
  const left = await page.evaluate(() =>
    JSON.stringify([document.documentElement.outerHTML, { ...localStorage }, { ...sessionStorage }, history.state, document.cookie]),
  );
  for (const secret of [pass, "ticket-"]) {
    expect(left).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);
  }

  /* Back is Acme's page, or the app. Neither signs in again. */
  await page.goBack();
  await expect(page.getByRole("button", { name: "Open FES AI" }).or(menuOf(page, DANA))).toBeVisible();
});

test("the same pass in two tabs signs in once", async ({ browser, dana, makePass }) => {
  const pass = await makePass({ sub: acmeUser(dana) });
  /* Two browsers, so that the first can't sign in the second one's tab. */
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const tabs = await Promise.all(contexts.map((context) => context.newPage()));
  for (const tab of tabs) await atAcme(tab, dana, pass);
  await Promise.all(tabs.map((tab) => press(tab, "Open FES AI")));

  const ended = await Promise.all(
    tabs.map(async (tab) => {
      await expect(menuOf(tab, DANA).or(heading(tab, REFUSED))).toBeVisible();
      return (await heading(tab, REFUSED).isVisible()) ? "refused" : "signed in";
    }),
  );
  expect(ended.sort()).toEqual(["refused", "signed in"]);
  await Promise.all(contexts.map((context) => context.close()));
});

const NOW = () => Math.floor(Date.now() / 1000);
const BAD: Record<string, () => Omit<PassOptions, "sub">> = {
  "has expired": () => ({ claims: { iat: NOW() - 60, exp: NOW() - 30 } }),
  "isn't valid yet": () => ({ claims: { iat: NOW() + 600, exp: NOW() + 630 } }),
  "is valid for too long": () => ({ claims: { exp: NOW() + 600 } }),
  "is for another address": () => ({ claims: { aud: "https://other.example" } }),
  "is from an unknown app": () => ({ claims: { iss: "https://other.example" } }),
  "someone else signed": () => ({ forged: true }),
  "is for someone without a link": () => ({ claims: { sub: "acme-nobody" } }),
};
for (const [what, options] of Object.entries(BAD)) {
  test(`a pass that ${what} signs in nobody`, async ({ context, dana, makePass, page }) => {
    await atAcme(page, dana, await makePass({ sub: acmeUser(dana), ...options() }));
    await press(page, "Open FES AI");
    await expect(heading(page, REFUSED)).toBeVisible();
    await expect(page.getByText("Go back to the app you came from and open FES AI again.")).toBeVisible();
    expect(await ticketsIn(context)).toEqual([]);
    await press(page, "Sign in");
    await expect(page).toHaveURL(/\/sign-in/);
  });
}

test("a good pass sent from another site signs in nobody", async ({ dana, makePass, page }) => {
  const pass = await makePass({ sub: acmeUser(dana) });
  await page.route("http://localhost:3190/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<form method="post" action="${baseURL}/host-sign-in"><input name="pass" value="${pass}"><button>Win a prize</button></form>`,
    }),
  );
  await page.goto("http://localhost:3190/");
  await press(page, "Win a prize");
  await expect(heading(page, REFUSED)).toBeVisible();
});

test("the same person, signed in already, just gets the app", async ({ context, dana, page, signIn }) => {
  await signIn();
  await context.clearCookies();
  await atAcme(page, dana);
  await press(page, "Open FES AI");
  await expectSignedIn(page, DANA);
  await atAcme(page, dana);
  await press(page, "Open FES AI");
  await expectSignedIn(page, DANA);
  expect(await ticketsIn(context)).toEqual([]);
});

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 812 },
})) {
  test(`on a ${size}, someone else who is signed in is asked first`, async ({ context, dana, page, signIn }) => {
    const omar = await signIn(OMAR);
    await page.setViewportSize(viewport);
    await atAcme(page, dana);
    await press(page, "Open FES AI");
    await expect(heading(page, "Switch accounts?")).toBeVisible();
    await expect(
      page.getByText(`You're signed in as ${omar.email}. Acme Jobs opened FES AI for a different account.`),
    ).toBeVisible();

    await press(page, "Stay signed in");
    await expectSignedIn(page, OMAR);
    expect(await ticketsIn(context)).toEqual([]);

    await atAcme(page, dana);
    await press(page, "Open FES AI");
    await press(page, "Switch account");
    await expectSignedIn(page, DANA);
    await expect(menuOf(page, OMAR)).toHaveCount(0);
  });
}

test("when signing out fails, they stay who they are", async ({ dana, page, signIn }) => {
  await signIn(OMAR);
  await atAcme(page, dana);
  await press(page, "Open FES AI");
  await expect(heading(page, "Switch accounts?")).toBeVisible();
  await page.route(`${OUTSIDE_URL}/sign-out`, (route) => route.abort());
  await press(page, "Switch account");
  await expect(heading(page, "Couldn't sign you out")).toBeVisible();
  await press(page, "Try again");
  await expect(heading(page, "Switch accounts?")).toBeVisible();
});

test("an account that needs a code goes to the usual sign-in", async ({ dana, page }) => {
  await atAcme(page, dana);
  await page.addInitScript(() => {
    /* What Clerk says after the ticket when there is a second factor. */
    const wait = setInterval(() => {
      const clerk = (window as unknown as { Clerk?: { __internal_state: { signInSignal(): { signIn: { status: string; ticket: unknown } } } } }).Clerk;
      if (!clerk) return;
      clearInterval(wait);
      const { signIn } = clerk.__internal_state.signInSignal();
      signIn.ticket = async () => {
        signIn.status = "needs_second_factor";
        return { error: null };
      };
    }, 1);
  });
  await press(page, "Open FES AI");
  await expect(heading(page, "One more step")).toBeVisible();
  await press(page, "Sign in");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("without a connection it says so, and goes on from there", async ({ dana, page }) => {
  await atAcme(page, dana);
  const ticket = `${baseURL}/host-sign-in/ticket`;
  await page.route(ticket, (route) => route.abort());
  await press(page, "Open FES AI");
  await expect(heading(page, "Couldn't reach FES AI")).toBeVisible();
  await page.unroute(ticket);
  await press(page, "Try again");
  await expectSignedIn(page, DANA);
});

test.describe("when AI is turned off at Acme Jobs", () => {
  const ENDED = "Your session from Acme Jobs has ended";
  const ask = async (page: Page, question: string) => {
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByRole("button", { name: "Send message" }).click();
  };

  for (const [size, viewport] of Object.entries({
    desktop: { width: 1280, height: 800 },
    phone: { width: 375, height: 812 },
  })) {
    test(`on a ${size}, the open chat closes in every tab, the running reply stops, and a new pass opens it all again`, async ({
      context,
      dana,
      page,
      request,
      setReply,
    }, { project }) => {
      const where = `(${project.name} ${size})`;
      const company = acmeUser(dana);
      const turn = async (ai: "on" | "off") =>
        expect((await request.post(`${OUTSIDE_URL}/host-app/notices`, { data: { company, ai } })).ok()).toBe(true);
      const first = `Is the walk-in warm? ${where}`;
      const long = `Write it all down. ${where}`;
      await setReply({ to: first, steps: [{ text: "It reads 50F." }] });
      await setReply({ to: long, steps: [{ text: "One line at a time. ".repeat(400), takes: 60_000 }] });

      await page.setViewportSize(viewport);
      await atAcme(page, dana);
      await press(page, "Open FES AI");
      await expectSignedIn(page, DANA);
      await ask(page, first);
      await expect(page.getByText("It reads 50F.")).toBeVisible();
      const chat = page.url();
      const other = await context.newPage();
      await other.goto(chat);
      await expect(other.getByText("It reads 50F.")).toBeVisible();

      await ask(page, long);
      await expect(page.getByText("One line at a time.").first()).toBeVisible();
      await turn("off");
      for (const tab of [page, other]) {
        await expect(heading(tab, ENDED)).toBeVisible();
        await expect(tab.getByText("It reads 50F.")).toHaveCount(0);
        await expect(tab.getByPlaceholder("Ask anything")).toHaveCount(0);
      }
      await page.reload();
      await expect(heading(page, ENDED)).toBeVisible();

      /* The host app doesn't take part in this: it would sign no pass while AI
         is off. */
      await turn("on");
      await page.reload();
      await expect(heading(page, ENDED)).toBeVisible();

      await atAcme(page, dana);
      await press(page, "Open FES AI");
      await expectSignedIn(page, DANA);
      await page.goto(chat);
      await expect(page.getByText("It reads 50F.")).toBeVisible();
      await expect(page.getByText("Your session from Acme Jobs has ended, so I stopped here.")).toBeVisible();
    });
  }

  test("someone's own sign-in stays, next to it and after it", async ({ browser, dana, page, request }) => {
    const theirs = await browser.newContext({ baseURL });
    await theirs.addCookies([{ name: PERSON_COOKIE, value: personCookie(dana), url: baseURL }]);
    const own = await theirs.newPage();
    await own.goto("/");
    await expectSignedIn(own, DANA);
    await atAcme(page, dana);
    await press(page, "Open FES AI");
    await expectSignedIn(page, DANA);

    await request.post(`${OUTSIDE_URL}/host-app/notices`, { data: { company: acmeUser(dana), ai: "off" } });
    await expect(heading(page, ENDED)).toBeVisible();
    await own.reload();
    await expectSignedIn(own, DANA);

    await press(page, "Sign out");
    await page.getByRole("button", { name: "Sign in", exact: true }).first().click();
    await expect(page.getByLabel("Email")).toBeVisible();
    await theirs.close();
  });
});
