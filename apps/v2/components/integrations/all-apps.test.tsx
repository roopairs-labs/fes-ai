// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import type { ConnectorCard } from "@/lib/connectors-data";
import type { CardActions } from "./integration-card";

/* Browsing Composio's catalog: what the list shows while a page or another
   category is on its way, with each answer given by hand. */

type Page = { results: ConnectorCard[]; status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted" };

let active = true;
let page: Page;
let asked: { args: unknown; more: number[] };

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  usePaginatedQuery: (query: never, args: never, options: never) => {
    if (!active) return convexReact.usePaginatedQuery(query, args, options);
    asked.args = args;
    return { ...page, loadMore: (count: number) => asked.more.push(count) };
  },
}));
const { CatalogApps } = await import("./all-apps");

const app = (name: string): ConnectorCard => ({
  slug: name.toLowerCase(), name, description: `${name} for work.`, logoUrl: null, categories: [], signIn: "API key",
});
const actions: CardActions = { connect() {}, disconnect() {}, dismiss() {} };
const list = (category: "CRM" | null) => (
  <CatalogApps category={category} listed={{ apps: [], soon: [] }} busy={null} actions={actions} />
);

beforeEach(() => {
  asked = { args: null, more: [] };
  page = { results: [], status: "LoadingFirstPage" };
});
afterAll(() => {
  active = false;
});

test("each app says how people connect it, and Load more asks for the next page", async () => {
  page = { results: [app("Jira"), app("Asana")], status: "CanLoadMore" };
  const view = await mountInTest(list(null));
  expect(asked.args).toEqual({});
  expect(view.text()).toContain("All toolkits");
  expect(view.text()).toMatch(/Jira API key Connect .*Asana API key Connect/);
  await view.press("Load more");
  expect(asked.more).toEqual([24]);
  await view.unmount();
});

test("the last category's apps stay until the next one's are in", async () => {
  page = { results: [app("Jira")], status: "Exhausted" };
  const view = await mountInTest(list(null));
  page = { results: [], status: "LoadingFirstPage" };
  await view.render(list("CRM"));
  expect(asked.args).toEqual({ category: "CRM" });
  expect(view.text()).toContain("CRM");
  expect(view.text()).toContain("Jira");
  page = { results: [app("Pipedrive")], status: "Exhausted" };
  await view.render(list("CRM"));
  expect(view.text()).toContain("Pipedrive");
  expect(view.text()).not.toContain("Jira");
  expect(view.text()).not.toContain("Load more");
  await view.unmount();
});
