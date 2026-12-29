import { fireTopic, speaksOfShock } from "./fireTalk";

/* Whether a message gives a sign of fire, gas, smoke, shock, a burn, a chemical
   or an injury. Fire and shock are read as the fire reply reads them, so "sales
   are on fire" is no sign of fire. */

/** Signs of harm the fire and shock judgments don't read. Each needs the thing
 *  that makes it harm: "smells", "hurt" or "burnt" alone say nothing of the sort,
 *  and a kitchen uses them all day. */
const SIGNS = [
  // Gas, fumes and smells that warn.
  "gas (?:smell|odou?r|leak\\w*|is (?:on|leaking))",
  "smell\\w* (?:of |like )?(?:(?:the|a|it'?s|something) )?(?:gas|propane|burn\\w*|smok[ey]\\w*|ammonia|chemicals?|rotten|sulfur)",
  "(?:burn\\w*|chemical|ammonia) (?:\\w+ )?(?:smell|odou?r|fumes?)",
  "(?:there'?s|leaking) gas",
  "leaking (?:propane|refrigerant|freon)",
  "rotten eggs?",
  "carbon monoxide",
  "(?:co|gas|fire) (?:alarm|detector) (?:is |keeps )?(?:going|went|beeping)",
  "ammonia",
  "refrigerant",
  "freon",
  "hiss(?:es|ing)?",
  "sparks|sparking",
  // Flames and safety parts.
  "pilot(?: light)?(?: [\\w-]+){0,4} (?:keeps|won'?t|went|goes|is out)",
  "flames? (?:is |are )?(?:(?:really|very|too|way) )?(?:high|big|huge|shooting|coming)",
  "(?:fryer|oven|grill|griddle|motor|compressor|smoker|outlet|panel|unit) (?:is |keeps |started )?smoking",
  "relight\\w*",
  "won'?t stay lit",
  "flare[- ]?ups?|flared up",
  "bypass\\w* (?:[\\w-]+ ){0,3}(?:limit|switch|safety|sensor|interlock|breaker|fuse|valve)",
  // Shock, burns and chemicals on a person.
  "electrocuted",
  "(?:burn(?:s|ed|t)?|scald(?:s|ed)?) (?:his|her|my|their|him|me|myself|himself|herself)",
  "(?:a|bad|got|second[- ]degree|third[- ]degree) burns?(?! ends)",
  "(?:he|she|i|someone|cook|server|dishwasher|guest) (?:just )?got burn(?:ed|t)",
  "chemical (?:spill|burn|splash)",
  "(?:bleach|degreaser|sanitizer|chemicals?|cleaner) (?:\\w+ ){0,2}(?:spill\\w*|splash\\w*|in (?:my|his|her|their) eyes?)",
  "(?:spill\\w*|splash\\w*|mix\\w*|breath\\w*) (?:\\w+ ){0,3}(?:bleach|degreaser|chemicals?)",
  // Injury and sudden illness.
  "(?:got|is|was|been|someone'?s|he'?s|she'?s|i'?m|badly|really) hurt",
  "hurt (?:himself|herself|myself|themselves|(?:his|her|my|their) (?:hand|arm|back|leg|foot|finger|head|eye|knee|wrist|neck|shoulder))",
  "injur\\w*",
  "bleeding(?! money| cash)",
  "cut (?:myself|himself|herself|themselves)",
  "cut (?:his|her|my|their) (?:\\w+ )?(?:hand|finger|thumb|arm|leg|palm|wrist|foot|head)",
  "(?:he|she|someone|i|cook|server|dishwasher|guest) (?:just )?(?:slipped|fell)",
  "slipped and fell",
  "broke (?:his|her|my|their) (?:hand|arm|leg|foot|finger|wrist|ankle|nose)",
  "sprain\\w*",
  "allergic reaction",
  "choking",
  "chest pain",
  "passed out(?! (?:the|some|menus?|flyers?|samples?|checks?|tips))",
  "(?:has|have|got|getting) (?:a )?(?:bad )?headaches?",
  "dizzy|nause\\w*|unconscious|faint(?:ed|ing)|collapsed|seizure|unresponsive",
  "not (?:breathing|responding)|can'?t breathe|trouble breathing|heart attack|having a stroke",
  "call(?:ed|ing)? 911",
  // Spanish. Fire and smoke are the fire judgment's.
  "(?:fuga|escape) de gas",
  "(?:huele|olor) a (?:gas|quemado|humo|amon[ií]aco)",
  "mon[oó]xido|amon[ií]aco|chispas(?! de)",
  "se quem(?:[oó]|aron)|a quemado|quemaduras?",
  "prendid[oa] la cocina|la cocina (?:est[aá] )?prendid[oa]",
  "descarga el[eé]ctrica",
  "(?:derram\\p{L}*|salpic\\p{L}*) (?:\\p{L}+ ){0,2}(?:cloro|qu[ií]mic\\p{L}*)",
  "sangr\\p{L}+|desmay\\p{L}*|herid[oa]s?|mare[oa]d[oa]s?|se cort[oó]|no (?:puede )?respira\\p{L}*",
];

const HARM = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SIGNS.join("|")})(?![\\p{L}])`, "iu");

/** Shock as a figure of speech: "sticker shock", "shocked at the prices". */
const SURPRISE = /\b(?:sticker shock|shock(?:ed|ing) (?:at|by how|how))/gi;

export const showsHarm = (text: string) =>
  fireTopic(text) !== null || speaksOfShock(text.replace(SURPRISE, " ")) || HARM.test(text);
