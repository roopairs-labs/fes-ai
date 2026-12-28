// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const agent = (key: string, integrations: string[], skills: string[]) => ({
  key,
  tools: { builtin: [], integrations },
  skills,
});
const LOADED = { starters: [agent("starter", [], [])], mine: [agent("oak", ["Oak Street "], ["belt SIZES"])] };

let active = true;
let agents: typeof LOADED | undefined = LOADED;
const memberQuery = { ...(await import("./use-member-query")) };
mock.module("./use-member-query", () => ({
  ...memberQuery,
  useMemberQuery: (query: never, args: never, region: string) =>
    active ? (args === "skip" ? undefined : agents) : memberQuery.useMemberQuery(query, args, region),
}));

const { useAgentAccess } = await import("./agent-access");

beforeEach(() => void (agents = LOADED));
afterAll(() => void (active = false));

/** Which of two apps and two skills the agent may use. */
function usable(agentKey: string | null) {
  const Probe = () => {
    const may = useAgentAccess(agentKey);
    return <>{[...["oak street", "Pine Street"].filter(may.app), ...["Belt sizes", "Coil charts"].filter(may.skill)].join()}</>;
  };
  return renderToStaticMarkup(<Probe />);
}

const EVERYTHING = "oak street,Pine Street,Belt sizes,Coil charts";

test("an agent uses the apps and skills it names", () => {
  expect(usable("oak")).toBe("oak street,Belt sizes");
  expect(usable("starter")).toBe("");
});

test("everything counts without an agent, and while the agents load", () => {
  expect(usable(null)).toBe(EVERYTHING);
  agents = undefined;
  expect(usable("oak")).toBe(EVERYTHING);
});
