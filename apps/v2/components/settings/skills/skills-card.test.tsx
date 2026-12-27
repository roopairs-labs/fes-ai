// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

/* What Settings > Skills says about each skill. The card runs for real against
   a stand-in Convex client. */

const install = (name: string, state: { enabled: boolean; available?: boolean }) => ({
  installId: name,
  name,
  verified: false,
  logoUrl: null,
  installedAt: 1,
  ...state,
});
const ROWS: Record<string, unknown> = {
  "skillStore:listInstalled": [
    install("Refrigerant charts", { enabled: true, available: true }),
    install("Belt sizes", { enabled: false, available: true }),
    install("Unavailable skill", { enabled: true, available: false }),
    install("Removed skill", { enabled: false, available: false }),
    install("From an older cache", { enabled: true }),
  ],
  "customSkills:listSkills": [{ id: "c1", name: "Weekly report", instructions: "Keep it short.", enabled: true }],
};

let active = false;
const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: true } : convexReact.useConvexAuth(),
  useQuery: (query: never, args: never) =>
    active ? ROWS[getFunctionName(query)] : convexReact.useQuery(query, args),
  useMutation: (mutation: never) => (active ? async () => null : convexReact.useMutation(mutation)),
}));

const { SkillsCard } = await import("./skills-card");

beforeAll(() => void (active = true));
afterAll(() => void (active = false));

test("each skill says whether chats can use it", () => {
  const rows = renderToStaticMarkup(<SkillsCard />)
    .split("<li")
    .slice(1)
    .map((row) => row.slice(row.indexOf(">") + 1).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
  expect(rows).toEqual([
    "Refrigerant charts Ready to use",
    "Belt sizes Paused",
    "Unavailable skill Not available right now",
    "Removed skill Not available right now",
    "From an older cache Ready to use",
    "Weekly report Ready to use",
  ]);
});
