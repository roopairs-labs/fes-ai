import { expect, test } from "bun:test";

import { createPlainDashes } from "../convex/inference/plainDashes";

/* Replies must never show an em dash, whatever the model writes. The text
   arrives in pieces cut anywhere, so every case runs whole and split into
   single characters. */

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
  ["an empty table cell", `| Phone | ${EM} |\n|${EM}|`, "| Phone | - |\n| - |"],
  ["used as a bullet", `${EM} breaker\n${EM}plug`, "- breaker\n- plug"],
  ["at the end of a line", `Two checks${EM}\nthe plug`, "Two checks -\nthe plug"],
  ["a row of them stays a rule", `Above\n\n${EM}${EM}${EM}\n\nBelow`, "Above\n\n---\n\nBelow"],
  ["inline code is untouched", `Type \`a ${EM} b\`${EM}then save`, `Type \`a ${EM} b\` - then save`],
  ["double backtick code is untouched", `\`\`a \` ${EM}\`\` b ${EM} c`, `\`\`a \` ${EM}\`\` b - c`],
  [
    "a code fence is untouched, text after it is not",
    `Run:\n\`\`\`js\nconst a = "${EM}"; // \`x\`\n\`\`\`\nDone ${EM} save it.`,
    `Run:\n\`\`\`js\nconst a = "${EM}"; // \`x\`\n\`\`\`\nDone - save it.`,
  ],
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

test("every piece of text shows at once: nothing is held back", () => {
  const plain = createPlainDashes();
  for (const piece of ["Call Acme", " ", EM, " ", "today", EM, "now"]) {
    expect(plain(piece).length).toBeGreaterThanOrEqual(piece.length);
  }
});
