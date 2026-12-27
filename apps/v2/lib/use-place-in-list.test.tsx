// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import { MOVE_AFTER_MS, usePlaceInList } from "./use-place-in-list";

function Requests({ from }: { from: string[] }) {
  const place = usePlaceInList<HTMLDivElement>();
  return (
    <main>
      <button>Settings</button>
      <div {...place}>
        {from.length === 0 && <p tabIndex={-1}>Nobody is waiting.</p>}
        {from.map((name) => (
          <div key={name} tabIndex={-1}>
            {name}
            <button>{`Approve ${name}`}</button>
            <button>{`Deny ${name}`}</button>
          </div>
        ))}
      </div>
    </main>
  );
}

const row = (name: string) => `${name} Approve ${name} Deny ${name}`;

async function visit(from: string[]) {
  const page = await mountInTest(<Requests from={from} />);
  const show = (names: string[]) => page.render(<Requests from={names} />);
  const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
  return {
    ...page,
    show,
    pass,
    /** Shows these, and lets the focus settle. */
    async settle(names: string[]) {
      await show(names);
      await pass(MOVE_AFTER_MS);
    },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("when the row you're in goes, you're on the one that took its place", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Bo");
  await page.settle(["Ann", "Cy"]);
  expect(page.focused()).toBe(row("Cy"));

  await page.focus("Approve Cy");
  await page.settle(["Ann"]);
  expect(page.focused()).toBe(row("Ann"));

  await page.settle([]);
  expect(page.focused()).toBe("Nobody is waiting.");
  await page.unmount();
});

test("rows that come and go above it don't change which one is next", async () => {
  const page = await visit(["Ann", "Bo", "Cy", "Di"]);
  await page.focus("Deny Bo");
  await page.settle(["Bo", "Cy", "Di"]);
  await page.settle(["Cy", "Di"]);
  expect(page.focused()).toBe(row("Cy"));

  await page.settle(["Ed", "Ann", "Cy", "Di"]);
  await page.settle(["Ed", "Ann", "Di"]);
  expect(page.focused()).toBe(row("Di"));
  await page.unmount();
});

test("a button that was only pressed counts, for browsers that don't focus those", async () => {
  const page = await visit(["Ann", "Bo"]);
  await page.press("Deny Ann");
  await page.settle(["Bo"]);
  expect(page.focused()).toBe(row("Bo"));
  await page.unmount();
});

test("the list changing again before the focus moves doesn't lose it", async () => {
  const page = await visit(["Ann", "Bo"]);
  await page.focus("Deny Ann");
  await page.show(["Bo"]);
  await page.pass(MOVE_AFTER_MS - 1);
  await page.show(["Bo", "Cy"]);
  expect(page.focused()).toBeNull();
  await page.pass(MOVE_AFTER_MS);
  expect(page.focused()).toBe(row("Bo"));
  await page.unmount();
});

test("someone who has gone on by then isn't pulled back, and keeps their new place", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Ann");
  await page.show(["Bo", "Cy"]);
  await page.focus("Deny Bo");
  await page.pass(MOVE_AFTER_MS);
  expect(page.focused()).toBe("Deny Bo");
  await page.settle(["Cy"]);
  expect(page.focused()).toBe(row("Cy"));
  await page.unmount();
});

test("someone who left before it moved isn't pulled back later either", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Ann");
  await page.show(["Bo", "Cy"]);
  await page.focus("Settings");
  await page.pass(MOVE_AFTER_MS);
  page.blur();
  await page.settle(["Cy"]);
  expect(page.focused()).toBeNull();
  await page.unmount();
});

test("leaving the page before it moves stops it", async () => {
  const page = await visit(["Ann", "Bo"]);
  await page.focus("Deny Ann");
  await page.show(["Bo"]);
  expect(jest.getTimerCount()).toBe(1);
  await page.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

test("you stay where you are if you've left the list, or another row goes", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Ann");
  await page.focus("Settings");
  await page.settle(["Bo", "Cy"]);
  expect(page.focused()).toBe("Settings");

  await page.focus("Deny Bo");
  await page.settle(["Bo"]);
  expect(page.focused()).toBe("Deny Bo");
  await page.unmount();
});
