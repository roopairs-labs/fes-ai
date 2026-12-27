import { describe, expect, test } from "bun:test";

import { chatTerm } from "../convex/storeSearch/chatTerm";
import { checkTerm } from "../convex/storeSearch/term";
import { TRADE_WORDS } from "../convex/storeSearch/tradeWords";

/* What a chat may send to the store search by itself (storeSearch/chatTerm.ts)
   and the rule every search follows (storeSearch/term.ts). */

const refused = { kind: "refuse", message: expect.stringContaining("Pass only the brand") };

describe("a search made of the person's own words goes out", () => {
  test.each<[typed: string, words: string, sent: string]>([
    ["Find a Vulcan fryer thermostat", "Vulcan fryer thermostat", "Vulcan fryer thermostat"],
    ["my true t-49f needs a door gasket", "True T-49F door gasket", "True T-49F door gasket"],
    ["my true t-49f needs a door gasket", "True T49F gasket", "True T49F gasket"],
    ["need 4 MERV 13 filters 20 x 25 x 1", "20x25x1 MERV 13 air filter", "20x25x1 MERV 13 air filter"],
    ["need 4 MERV 13 filters 20x25x1", "20 x 25 x 1 filter", "20 x 25 x 1 filter"],
    ["a 45/5 cap for the 120 volt Carrier", "45/5 MFD 120V run capacitor Carrier", "45/5 MFD 120V run capacitor Carrier"],
    ["Two Bobrick switches please", "Bobrick switch", "Bobrick switch"],
    ["the Électrolux™ one, model E32AR75", "Electrolux E32AR75", "Electrolux E32AR75"],
    ['a 24" shelf for the Metro rack', 'Metro 24" shelf', 'Metro 24" shelf'],
    ["part 00-719321-00001 for my Vulcan", "Vulcan 00-719321-00001", "Vulcan 00-719321-00001"],
    ["it keeps overheating", "commercial fryer high limit switch", "commercial fryer high limit switch"],
    ["the Rational part is 40.00.093P, 1.5 hp", "Rational 40.00.093P 1.5HP motor", "Rational 40.00.093P 1.5HP motor"],
  ])("typed %p, searched %p", (typed, words, sent) => {
    expect(chatTerm(words, [typed])).toEqual({ kind: "send", term: sent });
  });

  test("words from an earlier message in the chat count", () => {
    expect(chatTerm("Vulcan 1GR45M thermostat", ["Our Vulcan is a 1GR45M.", "It won't heat."])).toEqual({
      kind: "send",
      term: "Vulcan 1GR45M thermostat",
    });
  });

  test("the request around the product is left out, so a whole message never leaves", () => {
    const message = "Please find me a Vulcan fryer thermostat";
    expect(chatTerm(message, [message])).toEqual({ kind: "send", term: "Vulcan fryer thermostat" });
  });
});

describe("any other word waits for the person", () => {
  test.each<[why: string, words: string, notTyped: string[]]>([
    ["a name from a file or page", "Maria Lopez fryer thermostat", ["Maria", "Lopez"]],
    ["a part number the assistant came up with", "Vulcan thermostat 00-719321", ["00-719321"]],
    ["a code", "fryer hunter2", ["hunter2"]],
    ["a PIN", "fryer 4821", ["4821"]],
    ["a typed code with more on the end", "Vulcan 1GR45M-9", ["1GR45M-9"]],
    ["typed digits run together", "Vulcan 145", ["145"]],
  ])("%s", (_why, words, notTyped) => {
    expect(chatTerm(words, ["Find a thermostat for my Vulcan 1GR45M fryer, 45 lb"])).toEqual({
      kind: "ask",
      term: words,
      notTyped,
    });
  });

  test("words in another script are never read as punctuation", () => {
    expect(chatTerm("fryer 工资单", ["fryer"])).toMatchObject({ kind: "ask", notTyped: ["工资单"] });
  });

  test("a word split across two messages was not typed", () => {
    expect(chatTerm("AB12", ["the AB", "12 of them"])).toMatchObject({ kind: "ask" });
  });
});

describe("what never goes out, even when the person typed it", () => {
  test.each([
    "maria@example.com fryer",
    "https://example.com/fryer",
    "www.example.com fryer",
    "fryer example.com/words",
    "fryer words.example.com",
    "thermostat 510-555-0142",
    "thermostat (510) 555-0142",
    "gasket 123-45-6789",
    "gasket 4111 1111 1111 1111",
    "gasket 4111111111111111",
    "thermostat 123 Main St",
    "thermostat 4400 North Lake Blvd",
    "sk-or-v1-0123456789abcdef0123456789",
    "one two three four five six seven eight nine ten eleven",
    "commercial stainless replacement undercounter refrigerator compressor thermostat assembly",
    "x".repeat(90),
    "a",
    "find me a",
    "",
  ])("%p", (words) => {
    expect(chatTerm(words, [words])).toEqual(refused);
  });

  test("a long message", () => {
    const message =
      "Hi, our Vulcan fryer keeps overheating and Maria Lopez said the thermostat is bad, can you find us a new one before Friday please?";
    expect(chatTerm(message, [message])).toEqual(refused);
  });
});

describe("the rule every search follows", () => {
  test("the typed term, tidied", () => {
    expect(checkTerm("  Packard   45/5 \n capacitor ")).toEqual({ ok: true, term: "Packard 45/5 capacitor" });
  });

  test.each(["https://www.homedepot.com/p/x/1", "www.lowes.com/pd/x/1", "bob@example.com", " a ", "x".repeat(121)])(
    "refuses %p",
    (term) => {
      expect(checkTerm(term).ok).toBe(false);
    },
  );

  test("refuses every character that doesn't show in the box, and says so", () => {
    const hidden = {
      control: 0x00, softHyphen: 0xad, joiner: 0x34f, hangulFiller: 0x3164, zeroWidth: 0x200b, bidi: 0x202e, invisibleTimes: 0x2062,
      variation: 0xfe0f, halfwidthFiller: 0xffa0, braille: 0x2800, privateUse: 0xe000, tagLetter: 0xe0061, moreVariation: 0xe0100,
    };
    for (const [name, code] of Object.entries(hidden)) {
      const check = checkTerm(`fry${String.fromCodePoint(code)}er`);
      expect([name, check]).toEqual([
        name,
        { ok: false, message: "This text has hidden characters. Type the name instead of pasting it." },
      ]);
    }
  });

  test("keeps every space, accent, mark and script a person can see", () => {
    for (const term of ["Électrolux\u00A0E32", "24\u2033 shelf", "热电偶 fryer", "Bosch® 1⁄2\u2009in", "e\u0301lan", "fryer 🔥"]) {
      expect(checkTerm(term)).toEqual({ ok: true, term: term.replace(/\s+/g, " ") });
    }
  });
});

test("trade words are plain lower-case words, with no numbers in them", () => {
  for (const word of TRADE_WORDS) expect(word).toMatch(/^[a-z]+$/);
});
