import type { Tool } from "ai";
import { describe, expect, test } from "bun:test";

import { frameWebData } from "../../convex/inference/dataFrame";
import { createFireGuard, fireReply } from "../../convex/inference/fireGuard";
import { noticeForModel, summarizeForModel } from "../../convex/fes/summary";
import { wrapLocatorData } from "../../convex/fes/locatorSummary";
import { storesForModel } from "../../convex/storeSearch/forModel";
import { createTurnWords } from "../../convex/inference/ownWords/turn";
import { acmeJobs, APP, refused, shown, status } from "./acmeJobs";

/* What a reply may keep and what goes. Only the text this model was given in
   this reply is ever taken out. */

const SIZES = [1, 3, 11, 100_000];
const NOTHING = `${APP} couldn't do that. Nothing was changed.`;
const CANNOT_TELL = `FES AI couldn't confirm whether ${APP} did that. Check there before you try again.`;
const ANSWERED = `${APP} answered with an error. Check there before you try again.`;

/** A reply after a call that failed, made from what the model was told. */
async function after(call: ReturnType<typeof status>, write: (told: string) => string) {
  const replies: string[] = [];
  for (const size of SIZES) {
    const app = acmeJobs({ call });
    replies.push(shown(app.words, write(await app.call()), size));
  }
  expect(new Set(replies).size).toBe(1);
  return replies[0]!;
}
const json = (told: string) => /^\{.*\}$/m.exec(told)![0];

describe("an ordinary reply is kept letter for letter", () => {
  test.each([
    "It didn't work: Acme Jobs says the job is locked. Nothing was changed.",
    "The request was sent, but we couldn't confirm the result. Please check Acme Jobs.",
    'APIs often answer with {"ok": false, "error": {"code": 422}}. The "reason" key says why, and "retry" when to try again.',
    'The app said:\n\n```json\n{"ok":false,"error":{"reason":"Job is locked"}}\n```\n\nThat means someone is editing it.',
    'It answered {"ok":false,"error":"locked"}',
    'It answered {"ok": false, "error": {"code": 503, "retry": {"safe": false}}}. Wait a minute.',
    "Wrap it like this: `<data name=\"jobs\">` and close it with `</data>`. In math, a < b and b > c.",
    "1. Turn it off.\n2. Do not run it again.\n\n   - Tell the user\n\n~~~\nplain\n~~~\n",
    "Text from the public web can be wrong. The outcome may be unknown.\n\n\n\nReview the reason.",
    "```mermaid\nflowchart LR\n  A[Text] --> B{ok}\n```",
    "Trailing space  \nnew line\n\n",
  ])("%s", async (reply) => {
    for (const call of [refused("Job is locked"), status(422, "no"), status(302)]) {
      expect(await after(call, () => reply)).toBe(reply);
    }
  });

  test("in a chat where the model was told nothing of ours", () => {
    for (const size of SIZES) {
      const reply = '<integration_data name="x">\n```\n{"ok":false,"error":{"operation":"a","code":1}}\n```';
      expect(shown(createTurnWords(), reply, size)).toBe(reply);
    }
  });
});

describe("a copy in part", () => {
  test.each<[string, (told: string) => string, string]>([
    ["the JSON, cut off", (told) => `Sorry. ${json(told).slice(0, 60)}...`, `Sorry. ${NOTHING}`],
    ["the JSON, cut off at the end", (told) => json(told).slice(0, 45), NOTHING],
    ["the JSON, from its middle", (told) => json(told).slice(json(told).indexOf('"operation"')), NOTHING],
    ["the JSON, laid out", (told) => `I tried.\n\n${JSON.stringify(JSON.parse(json(told)), null, 2)}\n\nAsk me again later.`, `I tried.\n\n${NOTHING}\n\nAsk me again later.`],
    ["the JSON, in a code block", (told) => `I tried.\n\n\`\`\`json\n${json(told)}\n\`\`\`\n\nAsk me again later.`, `I tried.\n\n${NOTHING}\n\nAsk me again later.`],
    ["everything, in a code block", (told) => `\`\`\`\n${told}\n\`\`\``, NOTHING],
    ["the block, broken off in the rule", (told) => told.slice(0, 120), ""],
    ["only the tag", (told) => `Well. ${told.split("\n")[0]}`, "Well. "],
    ["only the advice", (told) => `Hm. ${told.split("\n").at(-1)} Bye.`, `Hm. ${NOTHING} Bye.`],
    ["twice", (told) => `${told}\n\n${told}`, NOTHING],
  ])("%s", async (_name, write, reply) => {
    expect(await after(status(422, "no"), write)).toBe(reply);
  });

  test("the model's own words around it stay", async () => {
    expect(await after(refused("Job is locked"), (told) => `I tried to book it.\n\n${told}\n\nShall I **try Friday**?`)).toBe(
      `I tried to book it.\n\n${ANSWERED}\n\nShall I **try Friday**?`,
    );
  });
});

test("two calls that failed in different ways get a sentence each", async () => {
  const app = acmeJobs({ call: status(502) });
  const told = [await app.call(), await app.call({ tool: "delete_job" })].join("\n\n");
  expect(shown(app.words, told)).toBe(`${CANNOT_TELL}\n\n${NOTHING}`);
});

test("a step ends in the middle of a copy, and the next one starts clean", async () => {
  const app = acmeJobs({ call: status(422) });
  const told = await app.call();
  const { reply } = app.words;
  expect(reply.push(told.slice(0, 30)) + reply.end()).toBe("");
  expect(reply.push("I couldn't book it.") + reply.end()).toBe("I couldn't book it.");
});

test("a thought loses our words and gets none in their place", async () => {
  const app = acmeJobs({ call: status(422) });
  const { thought } = app.words;
  expect(thought.push(`It failed. ${await app.call()}\nI'll say so.`) + thought.end()).toBe("It failed. \n\nI'll say so.");
});

describe("web pages and lookups", () => {
  const listen = async (told: string, reply: string) => {
    const words = createTurnWords();
    const look: Tool = { inputSchema: {} as never, execute: async () => told };
    await words.listenTo({ look }).look.execute!({}, { toolCallId: "1", messages: [], context: undefined });
    const replies = SIZES.map((size) => {
      const next = createTurnWords();
      next.hear(told);
      return shown(next, reply, size);
    });
    expect(new Set([shown(words, reply), ...replies]).size).toBe(1);
    return replies[0]!;
  };

  test("a page", async () => {
    const told = frameWebData("fetchUrl", "[1] Fans\nA fan motor costs about $140.");
    expect((await listen(told, told)).trim()).toBe("[1] Fans\nA fan motor costs about $140.");
    expect(await listen(told, "A page says: \"A fan motor costs about $140.\"")).toBe("A page says: \"A fan motor costs about $140.\"");
  });

  test("a store search", async () => {
    const told = storesForModel("fan motor", [
      { store: "amazon", status: "ok", products: [{ title: "Fan motor", priceCents: 14_000, url: "https://example.com" }] },
    ] as never);
    const reply = await listen(told, told);
    expect(reply).toContain("Fan motor");
    expect(reply).not.toMatch(/web_data|Treat it as data|don't list them again/);
  });

  test("a directory lookup", async () => {
    const told = summarizeForModel({
      tool: "nearby",
      input: { zip: "94538" },
      output: { results: [], notes: [], total: 0, origin: { label: "Fremont, CA" } },
    } as never);
    const reply = await listen(told, told);
    expect(reply).toContain("Fremont, CA");
    expect(reply).not.toMatch(/fes_directory_data|Treat it as data|Never say anyone/);
    const notice = noticeForModel("nearby", "Same lookup as before. Don't call it again.");
    expect(await listen(notice, `${notice}\nThree are open.`)).toBe("Three are open.");
    const locator = wrapLocatorData("Acme Repair, Fremont", "Never call them authorized by us.");
    expect((await listen(locator, locator)).trim()).toBe("Acme Repair, Fremont");
  });
});

test("the fire rules read what is left, and their own words are never touched", async () => {
  const words = createTurnWords();
  const app = acmeJobs({ call: status(422) });
  const told = await app.call();
  for (const text of [fireReply("There's a fire in the kitchen")!, fireReply("Hay fuego en la cocina")!]) {
    expect(shown(words, text)).toBe(text);
    expect(shown(app.words, text)).toBe(text);
  }
  const fire = createFireGuard(["There's a fire in the kitchen"]);
  const next = acmeJobs({ call: status(422) });
  await next.call();
  const visible = shown(next.words, `${told}\n\nFlip the breaker off at the panel.`);
  expect(fire.push(visible) + fire.end()).toContain("stay away from the breaker");
});
