// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import { ThreadErrorBoundary } from "./thread-view";

/* A reload ends an incognito chat and closes a locked one, so a chat that
   fails asks again on the spot and reloads only when nothing else can help. */

const ERROR = "This thread couldn't be loaded.";
const CODE_GONE = Object.assign(new Error("Failed to load chunk 812"), { name: "ChunkLoadError" });

/** What is wrong with the chat right now, if anything. */
let problem: Error | null;
let reloads: number;
let logged: { mockRestore: () => void };

function Chat() {
  if (problem) throw problem;
  return <p>Check the drain line first.</p>;
}

async function openChat(onBackHome?: () => void) {
  const page = await mountInTest(
    <ThreadErrorBoundary onBackHome={onBackHome}>
      <Chat />
    </ThreadErrorBoundary>,
  );
  Object.assign(window.location, { reload: () => (reloads += 1) });
  return page;
}

beforeEach(() => {
  [problem, reloads] = [CODE_GONE, 0];
  // React reports every error it catches.
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());

test("the first Try again asks for missing code once more, without a reload", async () => {
  const page = await openChat();
  expect(page.text()).toContain(ERROR);

  problem = null;
  await page.press("Try again");
  expect(page.text()).toBe("Check the drain line first.");
  expect(reloads).toBe(0);
  await page.unmount();
});

test("code that is missing twice needs a reload", async () => {
  const page = await openChat();
  await page.press("Try again");
  expect(page.text()).toContain(ERROR);
  expect(reloads).toBe(0);

  await page.press("Try again");
  expect(reloads).toBe(1);
  await page.unmount();
});

test("a chat whose messages can't be read never reloads the page", async () => {
  problem = new Error("Function execution timed out");
  const page = await openChat();
  await page.press("Try again");
  await page.press("Try again");
  expect(page.text()).toContain(ERROR);
  expect(reloads).toBe(0);
  await page.unmount();
});

test("Back home shows only where there is a home to go back to", async () => {
  let wentHome = 0;
  const chat = await openChat(() => (wentHome += 1));
  await chat.press("Back home");
  expect(wentHome).toBe(1);
  await chat.unmount();

  const incognito = await openChat();
  expect(incognito.text()).toContain("Try again");
  expect(incognito.text()).not.toContain("Back home");
  await incognito.unmount();
});
