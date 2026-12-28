// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { act, useSyncExternalStore } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import type { ConnectorCard } from "./connectors-data";

/* Searching every app: what the list says while a search is under way. The hook
   runs for real against a stand-in Convex client, and each test answers the
   searches by hand. */

type Search = {
  text: string;
  answer: (names: string[]) => Promise<void>;
  fail: () => Promise<void>;
};

let active = false;
let searches: Search[] = [];

const app = (name: string): ConnectorCard => ({
  slug: name.toLowerCase(),
  name,
  description: "",
  logoUrl: null,
  categories: [],
});

type Asked = Record<string, { args: { search: string } }>;

const answers = new Map<string, ConnectorCard[] | Error>();
const listeners = new Set<() => void>();
let version = 0;

const settle = (text: string, value: ConnectorCard[] | Error) =>
  act(async () => {
    answers.set(text, value);
    version += 1;
    for (const listener of listeners) listener();
  });

/** Every search the page is subscribed to, with its answer once it has one. */
function useAnswers(asked: Asked) {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return Object.fromEntries(
    Object.entries(asked).map(([key, { args }]) => {
      const text = args.search;
      if (!searches.some((search) => search.text === text)) {
        searches.push({
          text,
          answer: (names) => settle(text, names.map(app)),
          fail: () => settle(text, new Error("Server Error")),
        });
      }
      return [key, answers.get(text)];
    }),
  );
}

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useQueries: (asked: never) => (active ? useAnswers(asked) : convexReact.useQueries(asked)),
}));

const { useCatalogSearch } = await import("./connectors-data");

function Results({ query }: { query: string }) {
  const { results, failed, searching } = useCatalogSearch(query, true);
  const list = results ? results.map(({ name }) => name).join(" and ") : "no list";
  return <p>{[list, failed && "failed", searching && "searching"].filter(Boolean).join(", ")}</p>;
}

/** Past the pause for typing. */
const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 350)));

async function open(query: string) {
  const view = await mountInTest(<Results query={query} />);
  await pause();
  return {
    ...view,
    async type(next: string) {
      await view.render(<Results query={next} />);
      await pause();
    },
  };
}

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  searches = [];
  answers.clear();
});
afterAll(() => {
  active = false;
});

test("a new search clears the last one's error and shows it is looking", async () => {
  const view = await open("jira");
  await searches[0].fail();
  expect(view.text()).toBe("no list, failed");
  await view.type("asana");
  expect(view.text()).toBe("no list, searching");
  await searches[1].answer(["Asana"]);
  expect(view.text()).toBe("Asana");
  await view.unmount();
});

test("the last results stay until the new ones are in", async () => {
  const view = await open("jira");
  await searches[0].answer(["Jira"]);
  await view.type("asana");
  expect(view.text()).toBe("Jira, searching");
  await view.unmount();
});

test("a slow early answer doesn't replace a newer one", async () => {
  const view = await open("jira");
  await view.type("asana");
  await searches[1].answer(["Asana"]);
  await searches[0].answer(["Jira"]);
  expect(view.text()).toBe("Asana");
  await view.unmount();
});
