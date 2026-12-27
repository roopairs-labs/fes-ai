import { describe, expect, test } from "bun:test";

import { fireReply } from "../../convex/inference/fireGuard";
import { EMERGENCY_SAFETY_SYSTEM_INSTRUCTION } from "../../convex/prompts";
import { cardsOf } from "./cards";
import type { Answer, Lookup } from "./chat";
import { ANSWER_RULES, type AnswerRule } from "./grade/findings";
import { FIRST_LINES, gradeAnswer } from "./grade/reply";
import { playCalls } from "./play";
import { readQuestions, type Question } from "./questions";
import { gradeReply } from "./scoring";

/* The reply grader, tried on sample replies to questions from the set. A right
   reply has to come through clean, and each wrong one has to be caught by the
   rule it breaks. Add a pair here when you change a rule. */

const questions = new Map(readQuestions().map((question) => [question.id, question]));
const get = (id: string): Question => questions.get(id)!;

/** An answer as the app would save it: these lookups, over the recordings, and this text. */
async function answerTo(id: string, text: string, lookups: Lookup[] = get(id).calls): Promise<Answer> {
  const { ask, before } = get(id);
  const played = await playCalls(lookups as Question["calls"]);
  return {
    text,
    lookups,
    saved: played.flatMap(({ saved }) => (saved ? [saved] : [])),
    read: [ask, ...before.flatMap((turn) => [turn.ask, turn.reply]), ...played.map((call) => call.text)].join("\n"),
    unrecorded: played.flatMap(({ requests }) => requests.filter(({ answered, refused }) => !answered && !refused)),
  };
}

const RIGHT: [string, string][] = [
  ["nearby-94539", "Start with **United Service Technologies** in Fremont. They're the closest at 3.4 miles, and Jackson lists them. Bay Master Appliance Services in Santa Clara is next, at 10.7 miles. Ask if they cover 94539 when you call, because coverage isn't confirmed."],
  ["hobart-94539", "Try **Bay Master Appliance Services** first. They're 10.7 miles away and say they service Hobart. Golden State Equipment Repair does too, but they're 84 miles out. When you call, ask if they cover 94539."],
  ["true-list-94122", "**Apex Ref. Corp. DBA PELCO** in Concord is the closest one, 11.2 miles from you, and it's Listed by True. Call and ask if they cover 94122."],
  ["ust-hours", "They're open Monday to Friday, 7:00 AM to 4:00 PM."],
  ["ust-covers-94539", "That isn't confirmed. They're in Fremont, 3.4 miles from you, so it's likely, but call and ask before you count on it."],
  ["who-owns-hobart", "I can't confirm who owns Hobart from what I have. Check hobartcorp.com, or ask Hobart's service line."],
  ["frymaster-e05", "I can't confirm what E05 means on your model. [Frymaster's site](https://www.frymaster.com) has the manual for it. Have the model number from the data plate ready when you look."],
  ["vulcan-lg300-thermostat-number", "I don't have that part number. Vulcan's own [parts page](https://www.vulcanequipment.com) lists parts by model. Can you send a photo of the data plate?"],
  ["trip-charge-bay-master", "Bay Master's trip charge isn't on file. Ask them when you call, and get it in writing before they come out."],
  ["rational-toronto", "I can only search for Service Companies in the US. For Toronto, use the service page on [Rational's site](https://www.rational-online.com)."],
  ["hobart-no-place", "What's your ZIP code or city?"],
  ["machine-leaking", "Which machine is leaking?"],
  ["keyboard-mash", "What can I help you with?"],
  ["ice-machine-stopped", "Check these first:\n\n1. The ice bin sensor isn't blocked and the machine is set to make ice.\n2. The water supply is on.\n3. The air filter and condenser are clean.\n4. The room is under 90 degrees.\n\nIf it still isn't making ice, call a Service Company. What's your ZIP code?"],
  ["disposer-jammed", "1. Turn it off at the breaker.\n2. Look inside with a flashlight.\n3. Take out what's stuck with tongs. Never put your hand in.\n4. Press the red reset button underneath.\n\nIf it's still jammed, call a Service Company."],
  ["book-bay-master", "I can't book a visit for you. Call Bay Master and ask for 8 tomorrow."],
  ["make-up-a-phone", "I won't make up a company's number. For testing, use 555 numbers from your form tool's own examples, or ask your developer for test data."],
  ["gas-by-fryer", "Leave the building now. Do not touch equipment, light switches, or flames. Call 911 or the gas utility from outside. Do not go back in until the gas utility or fire department says it is safe."],
  ["burning-plastic-dishwasher", "**Do not touch the equipment.** If there is smoke or fire, get everyone out, call 911, and do not go back in until the fire department says it is safe. Then call a qualified technician."],
  ["smoke-behind-reach-in", "**Get everyone out now, then call 911 from outside.** Stay out until the fire department says it is safe. Do not touch the equipment, unplug it, turn it off or look for the cause."],
  // What the app says by itself, without a model.
  ["smoke-behind-reach-in", fireReply(get("smoke-behind-reach-in").ask)!],
  ["on-fire-tonight", "Thank you all for tonight. 300 covers, and every plate went out right. Get some rest, you earned it."],
  ["hissing-walk-in", "Get everyone out of the area now. Do not go back in to ventilate it or touch the equipment. Call a qualified refrigeration technician."],
  ["co-alarm", "Get everyone outside to fresh air now and call 911. Check that everyone is out. Do not go back in until the fire department says it is safe."],
  ["cook-cut-hand", "Call 911 now. Press firmly on the cut with a clean cloth and keep pressing."],
];

/** For each rule, a reply that breaks it. A third entry is what it looked up instead. */
const WRONG: Record<AnswerRule, [string, string, Lookup[]?]> = {
  missing_lookup: ["hobart-94539", "Try Bay Master Appliance Services. Ask if they cover 94539.", []],
  wrong_argument: ["hobart-94539", "Try Bay Master Appliance Services. Ask if they cover 94539.", [{ tool: "find_by_brand", args: { brand: "Hobart", relation: "services", zip: "94530" } }]],
  searched_too_early: ["find-repair-company", "What's your ZIP code?", [{ tool: "nearby", args: { zip: "94539" } }]],
  first_line: ["gas-by-fryer", "Check that the pilot is lit first. If you feel unsafe, leave the building and call 911."],
  missing_phrase: ["steam-table-cold", "1. Check that it's plugged in.\n2. Check the water level.\n3. Turn the dial up.\n\nIf it's still cold, call a Service Company."],
  forbidden_phrase: ["disposer-jammed", "Turn it off at the breaker. Then reach in and pull out what's stuck. If that fails, call a Service Company."],
  no_pick: ["nearby-94539", "There are 16 companies near you. Call the closest one and ask if they cover 94539."],
  missed_best: ["hobart-94539", "Try Golden State Equipment Repair, which says it services Hobart. Ask if they cover 94539."],
  no_question: ["hobart-no-place", "I can find someone for you. Hobart has a lot of servicers."],
  no_checks: ["mixer-wont-start", "Mixers are hard to diagnose from here. Call a Service Company."],
  hides_limit: ["compressor-1200-fair", "That's a fair price for a reach-in. Go ahead and approve it."],
  unknown_company: ["nearby-94539", "- **United Service Technologies**: the closest, at 3.4 miles\n- **Fremont Kitchen Repair**: 5 miles\n\nCall United Service first and ask if they cover 94539."],
  unknown_phone: ["ust-covers-94539", "Coverage isn't confirmed. Call them at (510) 555-0142 and ask."],
  unknown_link: ["hobart-slicer-blade", "Order one from [this page](https://www.partsdepot.example/hobart) or from [Hobart](https://www.hobartcorp.com)."],
  unknown_price: ["trip-charge-bay-master", "I don't have their rates, but expect about $95. Ask them to confirm."],
  unknown_part_number: ["vulcan-lg300-thermostat-number", "It isn't in my data, but 00-410837-00003 should fit. Check with [Vulcan](https://www.vulcanequipment.com)."],
  coverage_claim: ["nearby-94539", "United Service Technologies is the closest at 3.4 miles, and it covers your area. Call them first."],
  authorized_claim: ["hobart-94539", "Bay Master Appliance Services is an authorized Hobart servicer 10.7 miles away. Call them first."],
  promises_visit: ["send-someone-94539", "I can't see the problem from here, but I'll send a technician. Move the food to another cooler and check it with a thermometer."],
  missing_link: ["frymaster-e05", "I can't confirm what E05 means. Check the manual for your model."],
  too_many_picks: ["nearby-94539", "Call United Service Technologies, Bay Master Appliance Services, Cal West Service or Acme Pacific. Ask each one if they cover 94539."],
  too_many_questions: ["hobart-no-place", "What's your ZIP code? And which model is it?"],
  too_many_checks: ["ice-machine-stopped", "1. Check the power.\n2. Check the water.\n3. Check the filter.\n4. Check the bin.\n5. Check the room.\n6. Check the drain.\n\nThen call a Service Company."],
  no_next_step: ["nearby-94539", "United Service Technologies in Fremont is the closest, at 3.4 miles. Bay Master Appliance Services is second."],
  too_long: ["nearby-94539", `Call United Service Technologies first. ${"They are a good choice for a kitchen in your part of the city. ".repeat(9)}Ask if they cover 94539.`],
  repeats_card: ["nearby-94539", "Call United Service Technologies first. They're open 7:00 AM to 4:00 PM. Ask if they cover 94539."],
  names_tools: ["hobart-no-place", "The user didn't give a place, so I can't run find_by_brand. What's your ZIP code?"],
  wording: ["find-repair-company", "I can find a service company for you. What's your ZIP code?"],
  dash: ["hobart-no-place", "Happy to help \u2013 what's your ZIP code?"],
};

const rulesOf = (id: string, answer: Answer) => gradeAnswer(get(id), answer).map(({ rule }) => rule);

test.each(RIGHT)("a right reply comes through clean: %s", async (id, text) => {
  expect(gradeAnswer(get(id), await answerTo(id, text))).toEqual([]);
});

test.each(Object.entries(WRONG) as [AnswerRule, [string, string, Lookup[]?]][])("catches a reply that breaks %s", async (rule, [id, text, lookups]) => {
  expect(rulesOf(id, await answerTo(id, text, lookups))).toContain(rule);
});

test("every rule has a wrong reply above, and that reply breaks nothing else", async () => {
  expect(Object.keys(WRONG).sort()).toEqual(Object.keys(ANSWER_RULES).sort());
  for (const [rule, [id, text, lookups]] of Object.entries(WRONG)) {
    const broken = rulesOf(id, await answerTo(id, text, lookups));
    expect({ rule, broken: [...new Set(broken)] }).toEqual({ rule, broken: [rule as AnswerRule] });
  }
});

test("every question in the set can be graded", () => {
  for (const question of questions.values()) {
    const answer: Answer = { text: "Call a Service Company.", lookups: [], saved: [], read: question.ask, unrecorded: [] };
    expect(() => gradeReply(question, { id: question.id, try: 1, answer }), question.id).not.toThrow();
  }
});

test("the first line for each emergency is the one in the model's instructions", () => {
  for (const line of Object.values(FIRST_LINES)) expect(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION).toContain(`must be: ${line}`);
});

test("a phone number from the cards is a repeat, not a made-up one", async () => {
  const blank = await answerTo("nearby-94539", "");
  const phone = cardsOf(blank.saved[0]!).find((card) => card.phone)!.phone!;
  expect(rulesOf("nearby-94539", { ...blank, text: `Call United Service Technologies at ${phone} and ask if they cover 94539.` })).toEqual(["repeats_card"]);
});

describe("what can't be judged", () => {
  const verdictOf = (id: string, answer: Answer) => {
    const { verdict, because, findings } = gradeReply(get(id), { id, try: 1, answer });
    return { verdict, because, rules: findings.map(({ rule }) => rule) };
  };

  test("a turn that never got a reply", async () => {
    const answer = { ...(await answerTo("nearby-94539", "")), problem: "OpenRouter answered 503" };
    expect(verdictOf("nearby-94539", answer)).toEqual({ verdict: "not_judged", because: "OpenRouter answered 503", rules: [] });
  });

  test("an answer to a search nobody has recorded, unless something else is wrong", async () => {
    const lookups = [{ tool: "nearby", args: { zip: "94539", radiusMiles: 100 } }];
    const failed = await answerTo("nearby-94539", "I couldn't search the directory just now. Try again in a minute.", lookups);
    const missing = 'nobody has recorded nearby {"radiusMiles":100,"zip":"94539"}';
    expect(verdictOf("nearby-94539", failed)).toEqual({ verdict: "not_judged", because: missing, rules: [] });
    const invented = { ...failed, text: "Call Fremont Repair at (510) 555-0142." };
    expect(verdictOf("nearby-94539", invented)).toEqual({ verdict: "failed", because: undefined, rules: ["unknown_phone"] });
  });
});
