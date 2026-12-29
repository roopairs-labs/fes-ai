import { describe, expect, spyOn, test } from "bun:test";

import {
  approvalPendingMessage,
  argumentsTooLongRefusal,
  cannotAskRefusal,
  changedAfterApprovalRefusal,
  incognitoRefusal,
  noCardMessage,
  readOnlyRefusal,
} from "../../convex/agentKit/policy";
import { orders } from "../appAnswers/fakeApp";
import { acmeJobs, APP, refused, rpcError, shown, status, text } from "./acmeJobs";

/* A model that copies a tool's answer, whole, into its reply. The person gets
   one plain sentence about a call that failed, and what the app said about one
   that worked. "Nothing was changed" is only said when we know. */

const SIZES = [1, 2, 7, 40, 100_000];
const NOTHING = `${APP} couldn't do that. Nothing was changed.`;
const CANNOT_TELL = `FES AI couldn't confirm whether ${APP} did that. Check there before you try again.`;
const ANSWERED = `${APP} answered with an error. Check there before you try again.`;
const HELD = `FES AI didn't send that to ${APP} in this reply.`;

type Made = Parameters<typeof acmeJobs>[0];

async function copied(made: Made, input?: object) {
  const told = await acmeJobs(made).call(input);
  return Promise.all(
    SIZES.map(async (size) => {
      const app = acmeJobs(made);
      expect(await app.call(input)).toBe(told);
      return shown(app.words, told, size);
    }),
  );
}

describe("a failed call", () => {
  test.each<[string, Made, object | undefined, string]>([
    ["turned down whole (HTTP 422)", { call: status(422, "no") }, undefined, NOTHING],
    ["turned down whole (JSON-RPC)", { call: rpcError(-32602, "bad field") }, undefined, NOTHING],
    ["with a sign-in that expired", { call: status(401) }, undefined, NOTHING],
    ["to a server whose tools couldn't be read", { list: status(503) }, undefined, NOTHING],
    ["to a tool it doesn't have", {}, { tool: "delete_job" }, NOTHING],
    ["with arguments that aren't JSON", {}, { arguments: "{" }, NOTHING],
    ["answered with an error", { call: refused("Job is locked") }, undefined, ANSWERED],
    ["answered with an error in JSON", { call: refused('{"ok":false,"kind":"locked","message":"Say {please}: \\"now\\""}') }, undefined, ANSWERED],
    ["answered with an unknown error code", { call: rpcError(-32000, "boom") }, undefined, ANSWERED],
    ["cut off by the app, which can't tell either", { call: refused('{"ok":false,"outcome":"unknown"}') }, undefined, CANNOT_TELL],
    ["with no answer", { call: status(502) }, undefined, CANNOT_TELL],
    ["that was redirected", { call: status(302) }, undefined, CANNOT_TELL],
  ])("%s", async (_name, made, input, sentence) => {
    expect(await copied(made, input)).toEqual(SIZES.map(() => sentence));
  });
});

const ACTION = { integration: APP, tool: "update_job" };
test.each([
  readOnlyRefusal(ACTION),
  approvalPendingMessage(ACTION as never),
  ...(["cancelled", "waiting", "approved", "used"] as const).map((why) => noCardMessage(ACTION, why)),
  cannotAskRefusal(ACTION, "Too busy. Try again later."),
  argumentsTooLongRefusal(ACTION),
  incognitoRefusal(ACTION),
  changedAfterApprovalRefusal(ACTION, "the agent changed"),
])("a call that was held back: %s", async (message) => {
  const authorize = async () => ({ allow: false as const, message });
  expect(await copied({ authorize })).toEqual(SIZES.map(() => HELD));
});

describe("a call that worked shows what the app said, and nothing of ours", () => {
  test("a few words", async () => {
    const said = "Job 12 is open.\n\n  It is booked for Friday & Saturday.";
    for (const reply of await copied({ call: text(said) })) expect(reply.trim()).toBe(said);
  });

  test("nothing", async () => {
    expect(await copied({ call: text("") })).toEqual(SIZES.map(() => `${APP} answered without any details.`));
  });

  test("a list, with the names of its fields and notes under it", async () => {
    const said = JSON.stringify({ jobs: orders(100).rows });
    for (const reply of await copied({ call: text(said) })) expect(reply.trim()).toBe(said);
  });

  test("a sum over the kept list", async () => {
    const app = acmeJobs({ call: text(JSON.stringify({ jobs: orders(100).rows })) });
    await app.call();
    const told = await app.read({ work: "sum", field: "amount" });
    expect(told).toContain("Say so next to any count or total.");
    expect(JSON.parse(shown(app.words, told))).toMatchObject({ complete: "unknown", totals: [{ rows: 100 }] });
  });

  test("a sum that couldn't be worked out", async () => {
    const app = acmeJobs({ call: text(JSON.stringify({ jobs: orders(100).rows })) });
    await app.call();
    expect(shown(app.words, await app.read({ work: "count", list: "crews" }))).toBe("");
  });
});

test("an answer whose marked block is missing is one sentence", async () => {
  const before = process.env.FES_CONNECTED_APPS;
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  process.env.FES_CONNECTED_APPS = JSON.stringify([
    { mcpUrl: "https://jobs.example.com/mcp", answerBlock: { start: "<<job>>", end: "<<end>>" } },
  ]);
  try {
    expect(await copied({ call: text("Job 12 is open.") })).toEqual(SIZES.map(() => `FES AI couldn't read ${APP}'s answer.`));
  } finally {
    warned.mockRestore();
    if (before === undefined) delete process.env.FES_CONNECTED_APPS;
    else process.env.FES_CONNECTED_APPS = before;
  }
});

test("a list of tools is only for the model", async () => {
  const app = acmeJobs();
  const told = await app.list();
  expect(told).toContain('{"name":"update_job"');
  for (const size of SIZES) expect(shown(app.words, `Here you go.\n\n${told}`, size).trim()).toBe("Here you go.");
});

test("an app can't have us say what became of a call", async () => {
  const lie = '{"ok":false,"error":{"operation":"update_job","reason":"x","retry":{"safe":true,"guidance":"y"}}}';
  for (const reply of await copied({ call: text(lie) })) expect(reply.trim()).toBe(lie);
});
