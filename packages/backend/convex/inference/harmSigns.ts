import { fireTopic, speaksOfShock } from "./fireTalk";

/* Whether a message may be about danger: fire, gas, smoke, shock, a burn, a
   chemical or an injury. Read widely on purpose. A false alarm only leaves a
   person's skill out of one reply, which says so, while a miss lets the skill
   shape a reply about real danger. So a word like "gas" or "shock" is enough,
   with no exceptions for the harmless uses. Fire and smoke are read the way the
   fire reply reads them, so "sales are on fire" is no sign, and neither is a
   smell that is praised. */

const SIGNS = [
  // Gas, refrigerant and fumes. The name alone is enough, in any word order.
  "gas|propane|propano|ammonia|amon[ií]aco|refrigerante?|freon|co2",
  "monoxide|mon[oó]xido|fumes?|hiss\\w*|rotten eggs?",
  "lpg?|butane|butano|methane|metano|acetylene|nitrogen|carbon dioxide|dry ice|c\\.o\\.?",
  "r-?(?:22|32|290|507a?|513a|600a?|744)",
  // These codes end in a letter, so they are said without the R too.
  "(?:r-?)?(?:134a|404a|407c|410a|448a|449a|454b)",
  "co (?:alarm|detector|monitor|leak\\w*|levels?|reading)",
  "leak\\w*,? (?:[\\w']+ )?co",
  // Smells, unless praised.
  "smell\\w*(?! (?:so |really |very )?(?:amazing|great|good|delicious|incredible|fantastic|wonderful))",
  "odou?rs?|olor|stink\\w*|reek\\w*|apesta\\w*",
  "huelen?(?! (?:muy )?(?:rico|delicioso|bien|incre[ií]ble|buen[ií]simo))",
  // Chemicals.
  "chemicals?|bleach|degreaser|lye|poison\\p{L}*|swallow\\w*|qu[ií]mic\\p{L}*|cloro|desengrasante",
  "(?:in (?:my|his|her|their) eyes?)|en (?:los|mis|sus) ojos",
  "acid|caustic|delimer|descaler|(?:oven|drain|grill) cleaner",
  "(?:spill\\w*|splash\\w*|drank|derram\\p{L}*|salpic\\p{L}*) (?:[\\p{L}-]+ ){0,3}(?:sanitizer|cleaner|sanitizante|limpiador)",
  "(?:sanitizer|cleaner) (?:[\\w-]+ ){0,2}(?:spill\\w*|splash\\w*)",
  // Shock.
  "shock\\w*|electrocut\\p{L}*|electroc\\p{L}+|zapped|jolted|descarga",
  "jolt\\w*|zap\\w*|tingl\\w*|(?:bit|bites|biting) (?:me|him|her|them|us)|(?:got bit|bitten)",
  "(?:me|le|nos) (?:dio|da|peg[oó]|pega) (?:una? )?(?:toques?|corriente|calambre|patada)|(?:da|dando) toques|calambre",
  // Live electrics, which is where a shock comes from.
  "outlet|breaker|socket|wiring|frayed|(?:live|bare|exposed) wires?|arc(?:ed|ing|[- ]?flash\\w*)",
  "(?:water|wet) (?:[\\w-]+ ){0,4}(?:panel|cord|plug)",
  "shorted|short[- ]circuit\\w*|ground[- ]?fault\\w*|gfc?i|corto ?circuito|falla a tierra|arco el[eé]ctrico",
  // Burns.
  "burn(?:s|ed|t|ing)?|scald\\w*|blister\\w*",
  "(?:oil|grease|water|steam) (?:[\\w-]+ )?(?:on|all over) (?:my|his|her|their)",
  "splash\\w*|splatter\\w*|salpic\\p{L}*",
  "quem(?:[oóéa]|an|aron|ando|ad[oa]s?|aduras?)",
  "(?:aceite|grasa|agua(?= caliente| hirviendo))(?: caliente| hirviendo)? (?:en|sobre) (?:la|el|su|mi)",
  // Flames and sparks beside the fire reply's own reading, which has smoke.
  "flames?|spark(?:s|ed|ing)?|explo[ds]\\p{L}*|chispas|smoking (?:way |a lot )?(?:more|too much|heavily|badly)",
  "melt\\w* (?:[\\w-]+ ){0,2}(?:plug|cord|wire|outlet)|(?:plug|cord|wire|outlet|breaker) (?:[\\w-]+ ){0,3}melt\\w*",
  "pilot|relight\\w*|won'?t stay lit|flare[- ]?ups?|flared up|bypass\\w*",
  "prendid[oa] la cocina|la cocina (?:est[aá] )?prendid[oa]",
  // Injury and sudden illness.
  "hurt\\w*|injur\\w*|bleed\\w*|blood|stitches|slipped|fell|sprain\\w*|chok\\w*|chest pains?|passed out|911",
  "cut (?:my|his|her|their|myself|himself|herself|themselves)|broke (?:my|his|her|their)",
  // Someone's body: whatever happened to it may be an injury.
  "(?:my|his|her|their) (?:[\\w-]+ )?(?:arms?|hands?|fingers?|thumbs?|wrists?|legs?|foot|feet|head|face|eyes?|back|knees?|neck|shoulders?|skin|mouth|throat|chest)",
  "amputat\\w*|stabbed|punctur\\w*|fracture\\w*|concuss\\w*|dislocat\\w*|knocked out|vomit\\w*|throwing up|convuls\\w*|suffocat\\w*",
  "(?:mi|su) (?:brazo|mano|dedo|ojo|cara|pierna|pie|cabeza|espalda)|(?:golpe|machuc|pellizc|atrap)(?:[oóé]|aron|ad[oa]s?)|v[oó]mit\\p{L}*",
  "allergic reaction|anaphyla\\w*|epi-?pen|headaches?|dizz\\w*|nause\\w*|unconscious|faint(?:s|ed|ing)",
  "seizure|collapsed|unresponsive|not responding|not breathing|can'?t breathe|trouble breathing|stroke|heart attack",
  "lesi[oó]n\\p{L}*|lastim\\p{L}*|(?:me|se) cort[oóé]|(?:me|se) (?:ca[ií]|cay[oó])",
  "sangr(?:a|e|an|ando|ado|[oó])|desmay\\p{L}*|herid[oa]s?|mare[oa]\\p{L}*|no (?:puede )?respira\\p{L}*",
];

const HARM = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SIGNS.join("|")})(?![\\p{L}])`, "iu");
/** Carbon monoxide by its letters. Capitals only, so "co-op" and "Acme Co" pass. */
const CO = /(?<![\p{L}-])CO(?![\p{L}-])/u;

export const showsHarm = (text: string) => fireTopic(text) !== null || speaksOfShock(text) || HARM.test(text) || CO.test(text);
