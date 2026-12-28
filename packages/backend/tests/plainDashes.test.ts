import { expect, test } from "bun:test";

import { createAskUserQuestionTool } from "../convex/inference/askQuestion";
import { normalizeChartSpec } from "../convex/inference/chart";
import { createPlainDashes, plainDashesAfter } from "../convex/inference/plainDashes";
import { sanitizeTitle } from "../convex/inference/titles";

/* No em dashes in a reply's prose, and the swap must not change how the reply
   renders. The text arrives in pieces cut anywhere, so every case runs whole
   and split into single characters. */

const EM = "\u2014";

const CASES: [name: string, written: string, shown: string][] = [
  ["spaced", `Start with Acme ${EM} it is 4 miles away.`, "Start with Acme - it is 4 miles away."],
  ["unspaced", `Check the breaker${EM}then the plug.`, "Check the breaker - then the plug."],
  ["a range keeps its meaning", `Open 8 AM${EM}5 PM, Mon ${EM} Fri.`, "Open 8 AM - 5 PM, Mon - Fri."],
  ["after bold", `**Acme**${EM}closest to you`, "**Acme** - closest to you"],
  ["before bold", `Call today${EM}**before noon**`, "Call today - **before noon**"],
  ["last thing inside bold", `**Step 1${EM}** check the breaker`, "**Step 1 -** check the breaker"],
  ["spaced, last thing inside bold", `**Step 1 ${EM}** check the breaker`, "**Step 1 -** check the breaker"],
  ["before a quote", `They said${EM}"call back"`, 'They said - "call back"'],
  ["before closing punctuation", `(see the plate${EM}) and stop${EM}.`, "(see the plate -) and stop -."],
  ["first and last inside italics", `*${EM} Acme${EM}* said so`, "*- Acme -* said so"],
  ["last thing inside bold and italics", `**Acme *west${EM}*** is closest`, "**Acme *west -*** is closest"],
  ["before italics in a bullet", `* Acme${EM}*closest*`, "* Acme - *closest*"],
  ["inside a link's address", `[Parts](https://acme.test/a${EM}b) ${EM} start here`, "[Parts](https://acme.test/a%E2%80%94b) - start here"],
  ["inside an address, after brackets", `[Hobart](https://acme.test/Hobart_(company)${EM}history)${EM}start here`, "[Hobart](https://acme.test/Hobart_(company)%E2%80%94history) - start here"],
  ["inside brackets in an address", `[Hobart](https://acme.test/a_((b${EM}c)))${EM}start here`, "[Hobart](https://acme.test/a_((b%E2%80%94c))) - start here"],
  ["inside a numbered link's address", `See [the list][1].\n\n[1]: https://acme.test/parts${EM}list`, "See [the list][1].\n\n[1]: https://acme.test/parts%E2%80%94list"],
  ["inside an address in angle brackets", `<https://acme.test/a${EM}b>`, "<https://acme.test/a%E2%80%94b>"],
  ["in a link's words and right after it", `[Acme${EM}west](https://acme.test/a)${EM}4 miles`, "[Acme - west](https://acme.test/a) - 4 miles"],
  ["right after a bare address", `Book at https://acme.test/service${EM}they answer fast`, "Book at https://acme.test/service - they answer fast"],
  ["an empty table cell", `| Phone | ${EM} |\n|${EM}|`, "| Phone | - |\n| - |"],
  ["first on a line, it is not a bullet", `Call Acme\n${EM} they are close`, "Call Acme\n-\u00a0they are close"],
  ["first in a quote or a bullet", `> Call us\n> ${EM}Acme\n\n* ${EM} plug`, "> Call us\n> -\u00a0Acme\n\n* -\u00a0plug"],
  ["a sign-off copies without a backslash", `Thanks,\n${EM} David`, "Thanks,\n-\u00a0David"],
  ["a fence after it is text, so later dashes still change", `${EM} \`\`\`js\nDone ${EM} save it.`, "-\u00a0```js\nDone - save it."],
  ["alone under a paragraph, it is not a heading", `Call Acme\n${EM}\nThen Bravo`, "Call Acme\n-\u00a0\nThen Bravo"],
  ["at the end of a line", `Two checks${EM}\nthe plug`, "Two checks -\nthe plug"],
  ["a row of them stays text", `Above\n${EM}${EM}${EM}\nBelow`, "Above\n-\u00a0--\nBelow"],
  ["inline code is untouched", `Type \`a ${EM} b\`${EM}then save`, `Type \`a ${EM} b\` - then save`],
  ["double backtick code is untouched", `\`\`a \` ${EM}\`\` b ${EM} c`, `\`\`a \` ${EM}\`\` b - c`],
  [
    "a code fence is untouched, text after it is not",
    `Run:\n\`\`\`js\nconst a = "${EM}"; // \`x\`\n\`\`\`\nDone ${EM} save it.`,
    `Run:\n\`\`\`js\nconst a = "${EM}"; // \`x\`\n\`\`\`\nDone - save it.`,
  ],
  ["a ~~~ block is untouched", `~~~\na ${EM} b\n~~~\nDone ${EM} save it.`, `~~~\na ${EM} b\n~~~\nDone - save it.`],
  [
    "a block opened inside another ends with the first closing line, as it renders",
    `\`\`\`markdown\n# Notes\n\`\`\`js\nconst a = "x${EM}y";\n\`\`\`\nDone ${EM} save it.`,
    `\`\`\`markdown\n# Notes\n\`\`\`js\nconst a = "x${EM}y";\n\`\`\`\nDone - save it.`,
  ],
  [
    "a block with a shorter one inside is untouched to its own end",
    `\`\`\`\`\n\`\`\`js\na ${EM} b\n\`\`\`\nc ${EM} d\n\`\`\`\`\nDone ${EM} save it.`,
    `\`\`\`\`\n\`\`\`js\na ${EM} b\n\`\`\`\nc ${EM} d\n\`\`\`\`\nDone - save it.`,
  ],
  [
    "a block in a list is untouched, the rest of the list is not",
    `1. Run${EM}this:\n\n   \`\`\`\n   a ${EM} b\n   \`\`\`\n2. Save ${EM} done`,
    `1. Run - this:\n\n   \`\`\`\n   a ${EM} b\n   \`\`\`\n2. Save - done`,
  ],
  ["a block with Windows line endings is untouched", `\`\`\`\r\na ${EM} b\r\n\`\`\`\r\nDone ${EM} save it.`, `\`\`\`\r\na ${EM} b\r\n\`\`\`\r\nDone - save it.`],
  ["three stray backticks only cover their own line", `Wrap it in \`\`\` marks.\nDone ${EM} save it.`, "Wrap it in ``` marks.\nDone - save it."],
  ["a stray backtick only covers its own line", `The 5\` hose\nNext ${EM} the filter`, "The 5` hose\nNext - the filter"],
  ["no dashes, nothing changes", "Well-known 3-5 min, 10\u201312 psi, --force\n\n- one\n", "Well-known 3-5 min, 10\u201312 psi, --force\n\n- one\n"],
];

const write = (pieces: string[]) => {
  const plain = createPlainDashes();
  return pieces.map((piece) => plain(piece)).join("");
};

for (const [name, written, shown] of CASES) {
  test(name, () => {
    expect(write([written])).toBe(shown);
    expect(write([...written])).toBe(shown);
  });
}

test("where the text is cut never changes the result", () => {
  const whole = CASES.map(([, written]) => written).join("\n\n");
  const expected = write([whole]);
  for (let first = 0; first <= whole.length; first++) {
    for (const size of [1, 7, 40]) {
      const pieces = [whole.slice(0, first), whole.slice(first, first + size), whole.slice(first + size)];
      expect(write(pieces)).toBe(expected);
    }
  }
});

test("new text is read with the text before it, which stays as it is", () => {
  expect(plainDashesAfter(`Mon ${EM} Fri. `, `Sat ${EM} closed`)).toBe("Sat - closed");
  expect(plainDashesAfter(`\`\`\`\na\n`, `b ${EM} c\n\`\`\`\n\nDone ${EM} save it.`)).toBe(`b ${EM} c\n\`\`\`\n\nDone - save it.`);
});

test("new text without an em dash goes in as it is, even right after one", () => {
  expect(plainDashesAfter(`Open 8${EM}`, "9 on Mondays")).toBe("9 on Mondays");
});

test("skipping the lines above that don't matter never changes the result", () => {
  const whole = CASES.map(([, written]) => written).join("\n");
  for (let cut = 0; cut <= whole.length; cut++) {
    const text = `${whole.slice(cut)}${EM}`;
    const readsAll = createPlainDashes();
    readsAll(whole.slice(0, cut));
    expect(plainDashesAfter(whole.slice(0, cut), text)).toBe(readsAll(text));
  }
});

test("many edits near the end of a very long document don't read all of it each time", () => {
  const before = `${"Scrape the grill and wipe the hood filters down every night. ".repeat(80)}\n\n`.repeat(40);
  for (const text of ["Twice a week.", `Twice ${EM} a week.`]) {
    const started = performance.now();
    for (let edit = 0; edit < 30; edit++) plainDashesAfter(before, text);
    expect(performance.now() - started).toBeLessThan(200);
  }
});

test("chat titles, charts and question forms show none either", async () => {
  expect(sanitizeTitle(`"Walk-in cooler ${EM} warm overnight"`)).toBe("Walk-in cooler - warm overnight");

  const chart = normalizeChartSpec({
    type: "bar",
    title: `Repairs ${EM} 2026`,
    subtitle: `Fryers${EM}ovens`,
    yLabel: `Cost ${EM} USD`,
    source: `Invoices ${EM} June`,
    categories: [`Q1 ${EM} winter`, "Q2"],
    series: [`Fryer ${EM} line 1`],
    values: [[1, 2]],
  });
  expect(JSON.stringify(chart)).not.toContain(EM);
  expect(chart).toMatchObject({ title: "Repairs - 2026", subtitle: "Fryers - ovens", categories: ["Q1 - winter", "Q2"] });

  let form: unknown;
  const { execute } = createAskUserQuestionTool({
    said: [],
    onResult: async (payload) => {
      form = payload;
    },
  });
  const questions = [
    {
      question: `Which unit ${EM} the fryer or the oven?`,
      header: `Unit ${EM} type`,
      options: [{ label: `Fryer ${EM} gas`, description: `On the line${EM}left side` }, { label: "Oven" }],
    },
    { question: `What does the plate say ${EM} model and serial?`, placeholder: `Model ${EM} serial` },
  ];
  await execute!({ questions }, { toolCallId: "form-1", messages: [], context: {} });
  expect(JSON.stringify(form)).not.toContain(EM);
  expect(form).toMatchObject({
    questions: [
      { prompt: "Which unit - the fryer or the oven?", header: "Unit - type", options: [{ label: "Fryer - gas", description: "On the line - left side" }, { label: "Oven" }] },
      { prompt: "What does the plate say - model and serial?", placeholder: "Model - serial" },
    ],
  });
});

test("every piece of text shows at once: nothing is held back", () => {
  const plain = createPlainDashes();
  for (const piece of ["Call Acme", " ", EM, " ", "today", EM, "now"]) {
    expect(plain(piece).length).toBeGreaterThanOrEqual(piece.length);
  }
});
