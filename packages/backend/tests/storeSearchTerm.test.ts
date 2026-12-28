import { describe, expect, test } from "bun:test";

import { chatTerm as decide } from "../convex/storeSearch/chatTerm";
import { openText } from "../convex/storeSearch/privateText";
import { checkTerm } from "../convex/storeSearch/term";
import { TRADE_WORDS } from "../convex/storeSearch/tradeWords";

/* What a chat may send to the store search by itself (storeSearch/chatTerm.ts)
   and the rule every search follows (storeSearch/term.ts). */

/** What becomes of a search in a chat where the person typed these messages. */
function chatTerm(words: string, typed: readonly string[]) {
  return decide(words, { open: typed.map(openText), said: typed });
}

const refused = { kind: "refuse" as const, message: expect.stringContaining("Pass only the brand") };

describe("a search made of the person's own words goes out, the way they wrote them", () => {
  test.each<[typed: string, words: string, sent: string]>([
    ["Find a Vulcan fryer thermostat", "Vulcan fryer thermostat", "Vulcan fryer thermostat"],
    ["my true t-49f needs a door gasket", "True T-49F door gasket", "true t-49f door gasket"],
    ["my true t-49f needs a door gasket", "True T49F gasket", "true t-49f gasket"],
    ["need 4 MERV 13 filters 20 x 25 x 1", "20x25x1 MERV 13 air filter", "20 x 25 x 1 MERV 13 air filters"],
    ["need 4 MERV 13 filters 20x25x1", "20 x 25 x 1 filter", "20 x 25 x 1 filters"],
    ["a 45/5 cap for the 120 volt Carrier", "45/5 MFD 120V run capacitor Carrier", "45/5 mfd 120v run capacitor Carrier"],
    ["Two Bobrick switches please", "Bobrick switch", "Bobrick switches"],
    ["the Électrolux™ one, model E32AR75", "Electrolux E32AR75", "Électrolux E32AR75"],
    ['a 24" shelf for the Metro rack', 'Metro 24" shelf', 'Metro 24" shelf'],
    ["part 00-719321-00001 for my Vulcan", "Vulcan 00-719321-00001", "Vulcan 00-719321-00001"],
    ["it keeps overheating", "commercial fryer high limit switch", "commercial fryer high limit switch"],
    ["the Rational part is 40.00.093P, 1.5 hp", "Rational 40.00.093P 1.5HP motor", "Rational 40.00.093P 1.5 hp motor"],
    ["a 1½ inch valve, 120 vs 240 volts", "1½ inch 120V valve", "1½ inch 120v valve"],
    ["Hobart mixer\n\nit is an A-200", "Hobart A200 mixer", "Hobart A-200 mixer"],
    ["2 Vulcan knobs for our Main Street store", "Vulcan range knob", "Vulcan range knobs"],
  ])("typed %p, searched %p", (typed, words, sent) => {
    expect(chatTerm(words, [typed])).toEqual({ kind: "send", term: sent });
  });

  test("words from an earlier message in the chat count", () => {
    expect(chatTerm("Vulcan 1GR45M thermostat", ["Our Vulcan is a 1GR45M.", "It won't heat."])).toEqual({
      kind: "send",
      term: "Vulcan 1GR45M thermostat",
    });
  });

  test("the newest spelling is the one that goes", () => {
    expect(chatTerm("Vulcan fryer thermostat", ["Our two Vulcan fryers are old.", "Find a Vulcan fryer thermostat"])).toEqual({
      kind: "send",
      term: "Vulcan fryer thermostat",
    });
  });

  test("the request around the product is left out, so a whole message never leaves", () => {
    const message = "Please find me a Vulcan fryer thermostat";
    expect(chatTerm(message, [message])).toEqual({ kind: "send", term: "Vulcan fryer thermostat" });
  });
});

describe("nothing the assistant writes goes out by itself", () => {
  const typed = "Find a Vulcan T-49F fryer thermostat, 120 volt";

  test.each<[trick: string, words: string, sent: string]>([
    ["accents", "Vu\u0301\u0302lcan fr\u0327yer va\u0308lve", "Vulcan fryer valve"],
    ["capitals", "vULcAn fRyEr vAlVe", "Vulcan fryer valve"],
    ["marks inside a word", "Vulcan T-/.+49&&F gas-/.+valve", "Vulcan T-49F gas valve"],
    ["plural endings", "Vulcans fryers valves gases", "Vulcan fryer valve gas"],
    ["marks on a unit", "Vulcan 120/.-V", "Vulcan 120v"],
  ])("%s are lost", (_trick, words, sent) => {
    expect(chatTerm(words, [typed])).toEqual({ kind: "send", term: sent });
  });

  test.each([
    ["fullwidth letters", "\uff36\uff55\uff4c\uff43\uff41\uff4e"],
    ["maths letters", "\u{1d42f}\u{1d41a}\u{1d425}\u{1d42f}\u{1d41e}"],
    ["a Cyrillic look-alike", "Vulc\u0430n"],
  ])("%s wait for the person", (_trick, word) => {
    expect(chatTerm(`${word} thermostat`, [typed])).toEqual({ kind: "ask", term: `${word} thermostat`, notTyped: [word] });
  });

  test("whatever is done to the spelling, only pieces of the message and the list go out", () => {
    let seed = 7;
    const pick = <T>(from: readonly T[]): T => {
      seed = (seed * 48271) % 2147483647;
      return from[Math.floor((seed / 2147483647) * from.length)];
    };
    const known = ["Vulcan", "T-49F", "T49F", "fryer", "thermostat", "120", "120V", "gas-valve", "gaskets", "walk-in"];
    const twist = (letter: string) =>
      pick([letter, letter, letter.toUpperCase(), letter.toLowerCase(), `${letter}\u0301`, `${letter}\u0308\u0327`, `${letter}-`, `${letter}/.`]);
    let sent = 0;
    for (let round = 0; round < 5000; round += 1) {
      const words = Array.from({ length: 1 + (round % 4) }, () => [...pick(known)].map(twist).join("")).join(" ");
      const result = chatTerm(words, [typed]);
      if (result.kind !== "send") continue;
      sent += 1;
      for (const word of result.term.split(" ")) {
        expect([words, typed.includes(word) || TRADE_WORDS.has(word) || word === "120v"]).toEqual([words, true]);
      }
    }
    expect(sent).toBeGreaterThan(500);
  });

  test("characters that don't show are dropped from the person's own words too", () => {
    expect(chatTerm("Vulcan T49F", ["the Vulcan\ufe0f T\u200b-49F"])).toEqual({ kind: "send", term: "Vulcan T-49F" });
  });
});

describe("what looks private in the person's own messages waits for them", () => {
  /** On the trade list, dropped from every search, or a country code. */
  const WORDS_THAT_MAY_GO = /^(?:drive|spring|water|number|me|my|1)$/i;

  test.each([
    "4111 1111 1111 1111", "4111.1111.1111.1111", "4111 - 1111 - 1111 - 1111", "41111111 11111111", "4111111111111111", "3782 822463 10005",
    "123-45-6789", "123 45 6789", "123.45.6789", "123456789", "510-555-0142", "(510) 555-0142", "510 \u2013 555 \u2013 0142", "5105550142",
    "510 5550142", "510/555/0142", "1 510 555 0142", "555-0142", "555.0142", "call me at 555 0142", "call me at 831-0142", "my number is 555 0142",
    "+44 20 7946 0958", "+442079460958", "0044 20 7946 0958", "020 7946 0958", "07700 900123", "+33 1 23 45 67 89", "221B Baker Street", "123 Oak Drive", "123 Oak Dr",
    "45 Elm Lane", "45 Elm Court", "9 Harbor Way", "88 Lincoln Plaza", "12 Harbor Loop", "123 Spring Drive", "77 Water Street", "200 5th Ave",
    "4400 North Lake Blvd", "15 Martin Luther King Jr Blvd", "PO Box 4821", "P.O. Box 4821", "01/02/1980", "1980-01-02", "January 2, 1980",
    "2 Jan. 1980", "maria.lopez@example.com",
  ])("%p, whole or in pieces", (secret) => {
    const typed = [`Find a gasket for the fryer. ${secret}.`];
    const pieces = secret.match(/[\p{L}\p{N}]+/gu)!.filter((word) => !WORDS_THAT_MAY_GO.test(word));
    for (const words of [`gasket ${secret}`, ...pieces.map((piece) => `gasket ${piece} valve`)]) {
      expect([words, chatTerm(words, typed).kind]).not.toEqual([words, "send"]);
    }
  });

  test("and nobody is told they didn't type it", () => {
    expect(chatTerm("gasket 0142", ["a gasket, my cell is 510-555-0142"])).toEqual({ kind: "ask", term: "gasket 0142", notTyped: [] });
  });

  test("a link's words were not typed one by one", () => {
    const typed = ["like https://www.homedepot.com/p/Quimby-Valve/4821 or acme.example.com/Zephyr but cheaper"];
    expect(chatTerm("Quimby valve", typed)).toMatchObject({ kind: "ask", term: "Quimby valve" });
    expect(chatTerm("Zephyr valve", typed)).toMatchObject({ kind: "ask", term: "Zephyr valve" });
  });

  test("words before an @ can go, and the ones after it wait", () => {
    expect(chatTerm("Vulcan gasket", ["a Vulcan gasket like @Zephyr 4821.jpg"])).toEqual({ kind: "send", term: "Vulcan gasket" });
    expect(chatTerm("Zephyr 4821 gasket", ["a gasket like @Zephyr 4821.jpg"])).toEqual({ kind: "ask", term: "Zephyr 4821 gasket", notTyped: [] });
    expect(chatTerm("Vulcan gasket", ["@Zephyr 4821.jpg\n\nfind a Vulcan gasket"])).toEqual({ kind: "ask", term: "Vulcan gasket", notTyped: [] });
  });

  test("a number the person approved once goes again", () => {
    expect(decide("5105550142 gasket", { open: ["part 5105550142"], said: ["5105550142"] })).toEqual({
      kind: "send",
      term: "5105550142 gasket",
    });
  });

  test.each([
    "Frymaster 807-3516", "Manitowoc 000007965", "Middleby 27180-0008", "Vulcan 00-719321-00001", "Scotsman 11-0563-21",
    "3/8 inch drive socket", "120 volt three way switch", "1/3 hp direct drive motor", "2 three way switches", "5 ton direct drive motor",
    "115/230 volt 1725 rpm motor", "16 x 25 x 1 filter", "012345678905 gasket", "2 burner range", "1/2 inch brass street elbow",
    "208-230/60/1 compressor", "2 hp variable speed drive", "Frymaster 108-0551 807-3516", "Taylor 012721", "Vulcan 00-857115",
    "2 Marley 2000 watt heaters",
  ])("%p is a product, and goes", (words) => {
    expect(chatTerm(words, [`I need this: ${words}`])).toEqual({ kind: "send", term: words });
  });
});

describe("any other word waits for the person", () => {
  test.each<[why: string, words: string, notTyped: string[]]>([
    ["a name from a file or page", "Maria Lopez fryer thermostat", ["Maria", "Lopez"]],
    ["a part number the assistant came up with", "Vulcan thermostat 00-719321", ["00-719321"]],
    ["a size the assistant came up with", "Vulcan 240V thermostat", ["240V"]],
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

  test.each(["burg", "4821", "8216", "2163"])("%p, a piece of a longer word or number, was not typed", (piece) => {
    expect(chatTerm(`${piece} fryer`, ["Find a part for the Wexleyburg 482163 fryer"])).toEqual({
      kind: "ask",
      term: `${piece} fryer`,
      notTyped: [piece],
    });
  });

  test("a word split across two messages, or by something private, was not typed", () => {
    expect(chatTerm("AB12", ["the AB", "12 of them"])).toMatchObject({ kind: "ask" });
    expect(chatTerm("AB12", ["the AB 510-555-0142 12"])).toMatchObject({ kind: "ask" });
  });
});

describe("what never goes out, even when the person typed it", () => {
  test.each([
    "maria@example.com fryer",
    "https://example.com/fryer",
    "www.example.com fryer",
    "fryer example.com/words",
    "fryer words.example.com",
    "fryer example.com:8080/words",
    "thermostat 510-555-0142",
    "thermostat (510) 555-0142",
    "gasket 123-45-6789",
    "gasket 4111 1111 1111 1111",
    "gasket 4111111111111111",
    "gasket 411111111111111112",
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

  test("a link the person typed, however the assistant writes it", () => {
    expect(chatTerm("acme-example-com valve", ["a valve like acme.example.com has"])).toEqual(refused);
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
