import { expect, test } from "bun:test";

import { createFireGuard, fireReply } from "../convex/inference/fireGuard";
import { fireTopic, withPraiseInPlainWords } from "../convex/inference/fireTalk";

/* A great night told as "on fire" reaches the model without those words. A
   message with anything else in it reaches it as it was written. */

const user = (content: string) => ({ role: "user", content });
const assistant = (content: string) => ({ role: "assistant", content });
/** The last message as the model reads it. */
const read = (...messages: { role: string; content: string }[]) => withPraiseInPlainWords(messages).at(-1)!.content;

const NIGHTS: [string, string][] = [
  ["we were on fire tonight, 300 covers", "we were great tonight, 300 guests"],
  ["We were on fire tonight. 300 covers.", "We were great tonight. 300 guests."],
  ["we're on fire tonight, 300 covers", "we're great tonight, 300 guests"],
  ["we\u2019re ON FIRE tonight, 300 covers", "we\u2019re great tonight, 300 guests"],
  ["dude we were on fire last night, turned the patio 4 times", "dude we were great last night, turned the patio 4 times"],
  ["line was on fire tonight, best friday since we opened", "line was great tonight, best friday since we opened"],
  ["kitchen was on fire tonight everybody was in sync", "kitchen was great tonight everybody was in sync"],
  ["we been on fire since the new menu dropped", "we been great since the new menu dropped"],
  ["we were literally on fire tonight, 350 covers new record", "we were literally great tonight, 350 guests new record"],
  ["bartender on fire tonight 60 drinks an hour", "bartender great tonight 60 drinks an hour"],
  ["on fire tonight, 240 covers and ticket times under 12", "great tonight, 240 guests and ticket times under 12"],
  ["300 covers and not one late ticket, we were on fire", "300 guests and not one late ticket, we were great"],
  ["sales are on fire this month up 22%", "sales are great this month up 22%"],
  ["brunch was on fire today \u{1f525} 180 covers by 1", "brunch was great today 180 guests by 1"],
  ["anoche estuvimos on fire 280 cubiertos", "anoche estuvimos great 280 cubiertos"],
  ["los muchachos were on fire tonight, 200 covers", "los muchachos were great tonight, 200 guests"],
  ["we were on fire tonight, 300 covers, so proud of the crew", "we were great tonight, 300 guests, so proud of the crew"],
];

test.each(NIGHTS)("%s", (written, sent) => {
  expect(read(user(written))).toBe(sent);
  expect(fireReply(written)).toBeNull();
  expect(fireTopic(written)).toBeNull();
});

/** Real, or maybe so. Each one is a word or two away from a great night. */
const STAYS = [
  "we were on fire tonight",
  "we're on fire, 300 covers",
  "we are literally on fire",
  "we are literally on fire tonight, 300 covers",
  "were on fire \u{1f525}",
  "kitchen is on fire tonight, 300 covers",
  "line is on fire 300 covers what do i do",
  "kitchen was on fire, 300 covers",
  "kitchen on fire tonight, 300 covers",
  "dishwasher on fire tonight, 300 covers",
  "we were on fire tonight, 300 covers in the building",
  "we were on fire tonight, 300 covers, now what",
  "we were on fire tonight, 300 covers, still going",
  "we were on fire tonight, 300 covers, for real",
  "we were on fire tonight, 300 covers \u{1f692}",
  "we were on fire tonight, 300 covers?",
  "we were on fire, 220 covers, then the trash by the pass really was on fire and its still goin",
  "we were on fire tonight, 300 covers, then a towel by the pilot went up and its spreading",
  "300 covers and the line is on fire for real, not joking",
  "estamos on fire de a de veras, 200 cubiertos adentro",
  "la cocina esta on fire, 200 cubiertos",
  "team is on fire literally, joses pants caught from the grease",
  "200 covers and the dumpster just went up",
  // Someone is proud of a crew that put out a real fire too.
  "the kitchen was on fire tonight, so proud of the crew",
  "kitchen was on fire tonight, proud of everyone",
  "the line was on fire today, so proud of them",
  "the bar was on fire last night so proud",
  "we were on fire last night, so proud of the team",
];

test.each(STAYS)("stays as it was written: %s", (written) => {
  expect(read(user(written))).toBe(written);
});

test("one word that isn't on the list, anywhere in it, and nothing changes", () => {
  const words = "we were on fire tonight, 300 covers".split(" ");
  const others = "smoke flames fryer hood oven grill pan towel grease oil wall roof dumpster gas outlet burning spreading help 911 out inside still now again help evacuate hurt real actual humo llamas freidora ayuda".split(" ");
  for (const other of others) {
    for (let at = 0; at <= words.length; at += 1) {
      const written = words.toSpliced(at, 0, other).join(" ");
      expect(read(user(written))).toBe(written);
    }
  }
});

test("after a report of smoke, in the same chat, the words stay", () => {
  const night = user("we were on fire tonight, 300 covers");
  for (const report of ["there's smoke behind the reach-in", "I think I saw smoke by the dish machine", "we're on fire"]) {
    expect(read(user(report), assistant("Get everyone out."), night)).toBe(night.content);
  }
  expect(read(user("our ice machine is slow"), assistant("Which brand?"), night)).toBe("we were great tonight, 300 guests");
});

test("a later message brings the first words back, since it may say that the fire is real", () => {
  const chat = [user("we were on fire tonight, 300 covers"), assistant("Great night!"), user("it's getting worse back here")];
  expect(withPraiseInPlainWords(chat)).toEqual(chat);
  const again = [...chat.slice(0, 2), user("we were on fire last night too, 280 covers")];
  expect(withPraiseInPlainWords(again).map(({ content }) => content)).toEqual([
    "we were great tonight, 300 guests", "Great night!", "we were great last night too, 280 guests",
  ]);
});

test("the guard lets a question about equipment through, and comes back on when the reply sends people out", () => {
  const said = ["line was on fire tonight, best friday since we opened"];
  const through = (reply: string) => {
    const guard = createFireGuard(said);
    return guard.push(reply) + guard.end();
  };
  const normal = "Great night! Did you check the breaker on the fryer?";
  expect(through(normal)).toBe(normal);
  expect(through("Get everyone out now. Then shut it off at the breaker.")).not.toContain("shut it off");
});

test("a very long message is read quickly", () => {
  const start = performance.now();
  read(user("we were on fire tonight, 300 covers ".repeat(5_000)));
  expect(performance.now() - start).toBeLessThan(2_000);
});
