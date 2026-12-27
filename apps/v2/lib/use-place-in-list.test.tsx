// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import { usePlaceInList } from "./use-place-in-list";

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
  return {
    ...page,
    now: (names: string[]) => page.render(<Requests from={names} />),
    focused: () => page.focused()?.replace(/\s+/g, " ") ?? null,
  };
}

test("when the row you're in goes, you're on the one that took its place", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Bo");
  await page.now(["Ann", "Cy"]);
  expect(page.focused()).toBe(row("Cy"));

  await page.focus("Approve Cy");
  await page.now(["Ann"]);
  expect(page.focused()).toBe(row("Ann"));

  await page.now([]);
  expect(page.focused()).toBe("Nobody is waiting.");
  await page.unmount();
});

test("rows that come and go above it don't change which one is next", async () => {
  const page = await visit(["Ann", "Bo", "Cy", "Di"]);
  await page.focus("Deny Bo");
  await page.now(["Bo", "Cy", "Di"]);
  await page.now(["Cy", "Di"]);
  expect(page.focused()).toBe(row("Cy"));

  await page.now(["Ed", "Ann", "Cy", "Di"]);
  await page.now(["Ed", "Ann", "Di"]);
  expect(page.focused()).toBe(row("Di"));
  await page.unmount();
});

test("a button that was only pressed counts, for browsers that don't focus those", async () => {
  const page = await visit(["Ann", "Bo"]);
  await page.click("Deny Ann");
  await page.now(["Bo"]);
  expect(page.focused()).toBe(row("Bo"));
  await page.unmount();
});

test("you stay where you are if you've gone somewhere else since, or another row goes", async () => {
  const page = await visit(["Ann", "Bo", "Cy"]);
  await page.focus("Deny Ann");
  await page.focus("Settings");
  await page.now(["Bo", "Cy"]);
  expect(page.focused()).toBe("Settings");

  await page.focus("Deny Bo");
  await page.now(["Bo"]);
  expect(page.focused()).toBe("Deny Bo");
  await page.unmount();
});
