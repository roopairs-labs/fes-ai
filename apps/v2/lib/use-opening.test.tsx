// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLatched } from "./use-latched";
import { useOpening } from "./use-opening";

/* A dialog that asks an app something, like the store's install window. The
   app takes its time, so the dialog can be closed and another one opened
   before the answer is in. */

let answers: ((said: string) => void)[];
let shown: { name: string; open: boolean; said: string | null };
let ask: () => void;

function AppDialog({ name, open }: { name: string; open: boolean }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    shown = { name, open, said };
    ask = () => void new Promise<string>((resolve) => answers.push(resolve)).then(setSaid);
  });
  return null;
}

function Page({ id }: { id: string | null }) {
  const name = useLatched(id);
  const opening = useOpening(id);
  return name && <AppDialog key={opening} name={name} open={id !== null} />;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
let root: Root;

const open = (id: string | null) => act(() => root.render(<Page id={id} />));
const close = () => open(null);
const answer = (index: number, said: string) => act(async () => answers[index](said));

beforeAll(() => {
  Object.assign(page, {
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
beforeEach(() => {
  answers = [];
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  Object.assign(page, realPage);
});

test("an answer shows up in the dialog that asked", async () => {
  open("Parts Desk");
  ask();
  await answer(0, "is in");
  expect(shown).toEqual({ name: "Parts Desk", open: true, said: "is in" });
});

test("an answer that comes after closing never shows up in the next dialog", async () => {
  open("Parts Desk");
  ask();
  close();
  open("Vendor Portal");
  await answer(0, "is in");
  expect(shown).toEqual({ name: "Vendor Portal", open: true, said: null });
});

test("nor when the next one opens in its place", async () => {
  open("Parts Desk");
  ask();
  open("Vendor Portal");
  await answer(0, "is in");
  expect(shown).toEqual({ name: "Vendor Portal", open: true, said: null });
});

test("a dialog keeps its words while it closes, and starts fresh when it opens again", async () => {
  open("Parts Desk");
  ask();
  await answer(0, "is in");
  close();
  expect(shown).toEqual({ name: "Parts Desk", open: false, said: "is in" });
  open("Parts Desk");
  expect(shown).toEqual({ name: "Parts Desk", open: true, said: null });
});
