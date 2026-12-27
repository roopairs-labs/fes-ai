// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/* The server's answer is stood in for only while this file's tests run: a
   module mock outlives the file that made it. */
let active = false;
let answer: unknown;
const before = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...before,
  useQueries: (requests: never) => (active ? { features: answer } : before.useQueries(requests)),
}));

const { useDeploymentFeatures } = await import("./deployment-features");

function features() {
  let seen!: ReturnType<typeof useDeploymentFeatures>;
  function Probe() {
    seen = useDeploymentFeatures();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return seen;
}

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

test("until the server answers, everything is assumed on except invite emails", () => {
  for (const noAnswer of [undefined, new Error("Server Error")]) {
    answer = noAnswer;
    expect(features()).toEqual({ billing: true, search: true, memory: true, inviteEmail: false });
  }
  answer = { billing: false, search: false, memory: false, inviteEmail: true };
  expect(features()).toEqual(answer);
});
