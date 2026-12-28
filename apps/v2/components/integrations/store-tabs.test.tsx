// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { StoreTabs } from "./store-tabs";

const tabs = [
  { value: "all", label: "All" },
  { value: "connected", label: "Connected" },
];

/** What a screen reader is told about the row and each chip in it. */
const told = (nav?: boolean) =>
  [
    ...renderToStaticMarkup(
      <StoreTabs label="Filter" value="all" onChange={() => {}} tabs={tabs} nav={nav} />,
    ).matchAll(/<(?:div|button)[^>]*>/g),
  ].map(([tag]) => [...tag.matchAll(/(?:role|aria-[a-z]+)="[^"]*"/g)].join(" "));

test("chips that narrow the page say which one is pressed", () => {
  expect(told()).toEqual([
    'role="group" aria-label="Filter"',
    'aria-pressed="true"',
    'aria-pressed="false"',
  ]);
});

test("chips that are pages say which one is open", () => {
  expect(told(true)).toEqual(['role="navigation" aria-label="Filter"', 'aria-current="true"', ""]);
});
