/* "We were on fire tonight, 300 covers" is a great night. The Free model read it
   as a fire and sent everyone out. With an example of it in the emergency rules,
   it answered "200 covers and the dumpster just went up" with "Great night!".
   So the rules stay as they are, and a message that this file knows word for
   word reaches the model without "on fire" in it. The lists are of what may be
   said, never of what may not: with one word that isn't here, nothing changes. */

/** Nobody needs more than this to say it, and it keeps the patterns quick. */
const LONGEST = 300;

const NIGHT = "(?:night|day|shift|service|week|weekend|month|quarter|season|year|summer|winter|spring|fall|morning|afternoon|evening|lunch|brunch|dinner)";
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?(?: nights?)?";
const NOCHE = "(?:noche|dia|semana|mes|turno|servicio|temporada|fin de semana)";
const WHEN =
  "(?:tonight|tonite|today|yesterday|lately|(?:last|this|all|the (?:whole|entire)) " + NIGHT + "|at (?:lunch|brunch|dinner)|(?:on |last )?" + WEEKDAY +
  "|since (?:we (?:re)?-?opened|the new menu(?: dropped| launched| came out)?)|anoche|ayer|hoy|(?:esta|este|tod[oa] (?:la|el)) " + NOCHE + ")";

const PRAISED = "(?:(?:so|just|absolutely|literally|straight|totally) )*";
const TEAM = "(?:guys|boys|girls|team|crew|staff|cooks?|chefs?|sous|servers?|bartenders?|hosts?|runners?|grill guy|line cooks?)";
const SALES = "(?:sales|business|orders|reviews|reservations|bookings|catering|doordash|uber ?eats|grubhub)";
const EQUIPO = "(?:muchachos|equipo|cocineros?|meseros?|parrilleros?)";
const FUIMOS = "(?:estuv(?:o|e|imos|ieron)|anduv(?:o|e|imos|ieron)|were)";
const THE = "(?:(?:the|my|our|whole|entire) )*";

/** Who was on fire. A kitchen or a line can burn, so those count in the past
 *  alone and with a time, and people today only with a time. */
const ON_FIRE = new RegExp(
  "(?<![\\w'])(?:" +
    [
      "(?:(?:we|they|i|he|she|" + THE + "(?:" + TEAM + "|" + SALES + "|brunch|lunch|dinner))(?:'ve|'s)? )?(?:have |has )?(?:was|were|been) " + PRAISED + "on fire",
      THE + "(?:line|kitchen|bar|patio) was " + PRAISED + "on fire(?= " + WHEN + "\\b)",
      "(?:we're|we are|they're|they are|" + THE + TEAM + "(?: is| are)?) (?:so )?on fire(?= " + WHEN + "\\b)",
      THE + SALES + " (?:is|are) " + PRAISED + "on fire",
      "(?:(?:el|los|mi|mis|nuestro) " + EQUIPO + " )?" + FUIMOS + " on fire",
      "(?:la|mi|nuestra) (?:linea|cocina|barra) estuvo on fire(?= " + WHEN + "\\b)",
      "^on fire(?= " + WHEN + "\\b)",
    ].join("|") +
    ")\\b",
  "gu",
);

const COUNT =
  "(?:(?:over|about|almost|nearly|like|mas de|casi) )?\\d[\\d,.]*[k+]? (?:covers?|tickets|orders|drinks|cubiertos?|comandas|ordenes|platos|tacos|burgers|pizzas|wings|steaks)";
/** What shows that it is about business. One of these has to be there. */
const GOOD_NEWS = new RegExp(
  "(?<![\\w'])(?:" +
    [
      COUNT,
      "(?:our |the )?best (?:" + NIGHT + "|" + WEEKDAY + ")(?: (?:ever|yet|so far|in (?:years|months)|of the (?:year|month|summer|season)|since we (?:re)?-?opened))?",
      "(?:a |our )?(?:new |all[- ]time |house )*record(?: " + NIGHT + ")?",
      "(?:\\d+ )?sold[- ]out(?: nights?)?(?: in a row)?",
      "(?:every(?:one|body) was )?in sync",
      "(?:no|zero|0) (?:comps|complaints|refires|returns|late tickets)",
      "not (?:one|a single) (?:late ticket|complaint|comp|refire)",
      "turned the (?:patio|room|dining room) \\d+ times",
      "ticket times under \\d+",
      "up \\d+ ?%",
      "since the new menu(?: dropped| launched| came out)?",
      "sin una (?:sola )?queja",
    ].join("|") +
    ")(?![\\w%])",
  "gu",
);
/** Small additions: "by 8", "in 3 days", "with 3 cooks", "an hour". "So proud"
 *  is one too: after a real fire someone is proud of the crew as well. */
const DETAIL = new RegExp(
  "\\b(?:" + WHEN + "|(?:by|before) \\d{1,2}(?:[: ]?\\d\\d)? ?(?:am|pm)?|in \\d+ (?:hours|days|nights)|with (?:only |just )?\\d+ (?:cooks|servers)|(?:an|per) hour|a night|(?:on|in) the (?:line|patio)|on expo|(?:so )?proud(?: of (?:them|the team|the crew|my team|my crew|everyone))?|(?:every(?:one|body) )?went home happy)\\b",
  "gu",
);
const FILLER = new Set(
  "and the a so we i you guys did our of dude man bro bruh wey yo hey hi lol lmao haha hahaha jaja jajaja wow great good awesome amazing busy huge fun night team crew everyone everybody thanks too tambien y con que gran".split(" "),
);
/** Hands and faces that cheer. Any other emoji is an unknown word. */
const CHEERS = /[\u{1f525}\u{1f389}\u{1f64c}\u{1f4aa}\u{1f60e}\u{1f602}\u{1f44f}\u{1f4af}\u{1f973}\u{1f929}\u2764\u{1f3fb}-\u{1f3ff}]/gu;

/** Whether a whole message only tells of a great night. `words` has been through
 *  plain() in fireTalk.ts. */
export function isGreatNight(words: string): boolean {
  if (words.length > LONGEST || words.includes("?")) return false;
  const text = words.replace(CHEERS, " ").replace(/\s+/g, " ").trim();
  if ([...text.matchAll(ON_FIRE)].length !== 1) return false;
  const said = text.replace(ON_FIRE, " ");
  const rest = said.replace(GOOD_NEWS, " ");
  if (rest === said) return false;
  return (rest.replace(DETAIL, " ").match(/[^\s.,!;:()-]+/gu) ?? []).every((word) => FILLER.has(word));
}

/** The same message without the words that sound like a fire. "Covers" become
 *  guests, because the model took "410 covers" for a leak of R-410A. */
export const inPlainWords = (text: string) =>
  text.replace(/\bon\s+fire\b/gi, "great").replace(/\bcovers?\b/gi, "guests").replace(/\s*\u{1f525}/gu, "");
