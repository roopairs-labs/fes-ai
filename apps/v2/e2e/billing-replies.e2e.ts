import type { APIRequestContext, Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { lockChat, sendLocked } from "./locked/helpers";
import { elsewhere } from "./settings/helpers";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

test.skip(process.env.E2E_BILLING !== "on", "Requires the local billing stand-in.");

const fixture = (id: string) => `${OUTSIDE_URL}/billing-fixture?id=${encodeURIComponent(id)}`;
const account = async (request: APIRequestContext, id: string) => (await request.get(fixture(id))).json();
const paid = async (request: APIRequestContext, id: string, usage: number) =>
  request.put(fixture(id), { data: { plan: "mini", balances: { usage } } });

async function streamed(request: APIRequestContext, to: string): Promise<number> {
  const response = await request.get(`${OUTSIDE_URL}/replies?to=${encodeURIComponent(to)}`);
  return (await response.json()).streamed;
}

async function send(page: Page, prompt: string) {
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(prompt);
  await composer.press("Enter");
}

test("only one signed-in reply starts on the last cent", async ({ browserName, page, request, setReply, signIn }) => {
  const first = `First last-cent reply ${browserName}`;
  const second = `Second last-cent reply ${browserName}`;
  const person = await signIn();
  await paid(request, person.id, 0.01);
  await setReply({ to: first, steps: [{ text: "One funded answer.", wait: 2_000, cost: 0.01 }] });
  await setReply({ to: second, steps: [{ text: "This would exceed the balance.", cost: 0.01 }] });
  const secondTab = await page.context().newPage();
  await Promise.all([page.goto("/"), secondTab.goto("/")]);
  await send(page, first);
  await expect.poll(() => streamed(request, first)).toBe(1);
  await send(secondTab, second);
  await expect(secondTab.getByText("You're out of included usage for now.")).toBeVisible();
  await expect(page.getByText("One funded answer.")).toBeVisible();
  await expect.poll(() => account(request, person.id)).toMatchObject({ usage: 0, confirms: 1, activeHolds: 0 });
  expect(await streamed(request, second)).toBe(0);
});

test("a stopped reply charges only its finished step", async ({ browserName, page, request, setReply, signIn }) => {
  const question = `Partial billing reply ${browserName}`;
  const person = await signIn();
  await paid(request, person.id, 1);
  await setReply({
    to: question,
    steps: [
      { tool: "getWeather", input: {}, cost: 0.004 },
      { text: "The abandoned second step.", wait: 5_000, cost: 0.02 },
    ],
  });
  await page.goto("/");
  await send(page, question);
  await expect.poll(() => streamed(request, question)).toBe(2);
  await page.getByRole("button", { name: "Stop generating" }).click();
  await expect.poll(() => account(request, person.id)).toMatchObject({ usage: 0.996, confirms: 1, activeHolds: 0 });
  await expect(page.getByText("The abandoned second step.")).toHaveCount(0);
});

test("a failed provider reply releases the reservation", async ({ browserName, page, request, setReply, signIn }) => {
  const question = `Release an abandoned reserve ${browserName}`;
  const person = await signIn();
  await paid(request, person.id, 0.01);
  await setReply({ to: question, steps: [{ status: 400, message: "This model is offline for maintenance." }] });
  await page.goto("/");
  await send(page, question);
  await expect(page.getByText("This model is offline for maintenance.")).toBeVisible();
  await expect.poll(() => account(request, person.id)).toMatchObject({ usage: 0.01, releases: 1, activeHolds: 0 });
  expect(await account(request, person.id)).toMatchObject({ confirms: 0, tracks: 0 });
});

for (const locked of [false, true]) {
  test(`an unavailable balance cannot start a ${locked ? "locked" : "normal"} reply`, async ({ browserName, page, request, setReply, signIn }) => {
    const question = `Billing service offline ${locked} ${browserName}`;
    const person = await signIn();
    await paid(request, person.id, 1);
    await setReply({ to: question, steps: [{ text: "A provider must not send this." }] });
    await page.goto("/");
    if (locked) await lockChat(page);
    await request.put(fixture(person.id), { data: { plan: "mini", available: false } });
    if (locked) await sendLocked(page, question);
    else await send(page, question);
    await expect(page.getByText(/couldn.t confirm your balance/i)).toBeVisible();
    expect(await streamed(request, question)).toBe(0);
    expect(await account(request, person.id)).toMatchObject({ confirms: 0, tracks: 0 });
  });

  test(`a ${locked ? "locked" : "normal"} reply with an own key needs no balance`, async ({ browserName, page, request, setReply, signIn }) => {
    const question = `Personal key with empty balances ${locked} ${browserName}`;
    const person = await signIn();
    const backend = await elsewhere(person);
    await backend.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: `made-up-key-${browserName}` });
    await page.addInitScript((id) => localStorage.setItem(`funnel:paid:${id}`, "1"), person.id);
    await paid(request, person.id, 0);
    await setReply({ to: question, steps: [{ text: "My key funded this answer.", cost: 0.01 }] });
    await page.goto("/");
    if (locked) await lockChat(page);
    await paid(request, person.id, 0);
    if (locked) await sendLocked(page, question);
    else await send(page, question);
    await expect(page.getByText("My key funded this answer.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
    expect(await account(request, person.id)).toMatchObject({
      usage: 0, activeHolds: 0, holds: 0, confirms: 0, releases: 0, tracks: 0, customerReads: 0,
    });
  });
}

test("a shared locked reply settles its measured cost", async ({ browserName, page, request, setReply, signIn }) => {
  const question = `Shared locked billing ${browserName}`;
  const person = await signIn();
  await paid(request, person.id, 1);
  await setReply({ to: question, steps: [{ text: "A funded answer stays locked.", cost: 0.015 }] });
  await page.goto("/");
  await lockChat(page);
  await page.getByPlaceholder("Ask anything (locked chat)").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("A funded answer stays locked.")).toBeVisible();
  await expect.poll(() => account(request, person.id)).toMatchObject({
    usage: 0.985, holds: 1, confirms: 1, tracks: 1, activeHolds: 0,
  });
});
