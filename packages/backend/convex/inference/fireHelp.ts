/* First aid, the hood's pull station and the company search, for fireOrders.ts.
   They are right while something may be burning, but they read like orders about
   the equipment: "turn him on his side", "check if he's breathing", "open until
   5 PM". Only these words are set aside. The rest of the sentence is still read. */

/** Stands in for words set aside here. fireAllowed.ts knows it. */
export const AID = "aid";

const WHO = "(?:him|her|them|someone|(?:the|your) (?:line )?(?:person|victim|patient|cook|chef|server|manager|coworker|employee|worker|child|baby))";
const THEIR = "(?:his|her|their|your|the)";
const BODY = "(?:(?:burned|injured|hurt) )?(?:head|chin|neck|chest|arms?|hands?|legs?|foot|feet|fingers?|skin|face|eyes?|wounds?|cuts?|burns?|mouth|nose|airway)";
const WORN = "(?:rings?|watch(?:es)?|jewelry|bracelets?|shoes?|gloves?|clothing|clothes)";
const CLOTH = "(?:cloth|gauze|bandages?|dressing|sheet|plastic wrap|cling film)";
const AED = "(?:aed|defibrillator|dea|desfibrilador)";
/** "Sit him down", but not "sit him down in the kitchen". */
const THERE = "(?! (?:to|from|in|inside|near|next|by|at|beside)\\b)";
const DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?";

const FIRST_AID = [
  "(?:start|begin|do|give|continue|perform) (?:cpr|(?:chest )?compressions|(?:\\d+|two|five) (?:[\\w-]+ )?(?:blows|thrusts|compressions|breaths)|rescue breaths)",
  "push (?:down )?(?:hard|firmly)(?: and fast)?(?: (?:in|on) the (?:center|middle) of (?:the|his|her|their) chest|(?<= and fast)(?! (?:on|at|against)\\b))",
  "(?:place|put) (?:the heel of )?(?:one|your|the|both|your other|the other) hands? on (?:(?:the (?:center|middle) of )?(?:the|his|her|their) chest|top(?! of (?!the first|the other)))",
  "let (?:the|his|her|their) chest (?:come|rise|spring) (?:all the way )?back up",
  "(?:send|have|get|ask) (?:someone|somebody|one person|another person|a coworker) (?:to )?(?:for|find|get|bring) (?:an?|the)(?: nearest)? " + AED,
  "(?:use|turn on|switch on|attach) (?:an?|the) " + AED,
  "(?:turn|roll) " + WHO + " (?:over )?on(?:to)? (?:his|her|their|one|the) (?:left |right )?(?:side|back)",
  "(?:lay|lie|sit|help|prop|keep|place|put) " + WHO + " (?:(?:flat |down )?on (?:his|her|their|the) (?:back|side)|in (?:the|a) recovery position|(?:down|up|upright|flat|still|warm|calm|comfortable|awake|lying down|sitting up)\\b" + THERE + ")",
  "(?:have|ask|help|let|tell|get) " + WHO + " (?:to )?(?:sit|lie|lay|rest|lean)(?: (?:down|still|flat|up|upright|back|forward)\\b)*" + THERE,
  "(?:move|get|carry|take|bring|help) " + WHO + " (?:out )?(?:in)?to (?:the )?(?:fresh|open) air",
  "(?:take|drive|get|bring) " + WHO + " to (?:the |an )?(?:er|emergency room|hospital|urgent care|doctor|ambulance)",
  "see (?:a|your|the) doctor|have (?:a|the) (?:doctor|paramedic|nurse)s? (?:look at|check|see) (?:it|anyone|everyone|" + WHO + "|" + THEIR + " " + BODY + ")",
  "give " + WHO + " (?:some )?(?:space|air|room)|put (?:the (?:call|phone|operator)|your phone|them|it|911) on speaker(?:phone)?",
  "stand behind " + WHO + "|wrap your arms around (?:his|her|their) waist|make a fist(?!-)",
  "(?:tilt(?:ing)?|lift(?:ing)?|raise|support|cool|rinse|flush|cover|wrap|bandage|elevate|press (?:firmly |hard |down )?on) (?:" + THEIR + " )(?:person'?s )?" + BODY + "\\b(?! of)(?: (?:back|up|still|loosely|gently|slightly))?(?: with (?:a |an )?(?:[\\w-]+ ){0,3}" + CLOTH + ")?",
  "(?:run|pour|hold) (?:cool|cold|lukewarm|running|clean)(?: running)? water (?:over|on) " + THEIR + " " + BODY + "\\b(?! marks?)",
  "cover it loosely with (?:a |an )?clean " + CLOTH,
  "(?:take off|remove|loosen) (?:(?:any|all|tight|wet|burned|" + THEIR + ") ){0,2}" + WORN + "(?:,? (?:and|or) (?:(?:any|all|tight|wet|burned|" + THEIR + ") ){0,2}" + WORN + ")*",
  "(?:take out|remove) (?:(?:(?:any|his|her|their|your) )?contact lens(?:es)?|(?:any|his|her|their|your) contacts)",
  "(?:check|see|watch|look|listen|make sure|confirm)(?: to see)?(?: that| if| whether| for)? (?:" + WHO + "|he|she|they|anyone)(?:'s|'re| is| are)? (?:still )?(?:breathing|breathes?|responding|responsive|awake|conscious)",
  "(?:check|watch|look|listen|monitor) (?:(?:for|a|normal|" + THEIR + ") ){0,2}(?:breathing|pulse)",
  "(?:check|look|watch) (?:(?:" + WHO + "|yourself|everyone) )?for (?:burns|injuries|bleeding|trouble breathing|signs of (?:shock|life)|cough\\w*|dizz\\w*|confus\\w*|swelling)",
  "(?:keep|open) (?:his|her|their|the) " + BODY + "(?: (?:up|open|still|raised|elevated|clean|cool|covered|straight|back|above (?:the|his|her|their) heart))?\\b(?! of)",
  "stay with " + WHO + THERE,
  "put (?:on )?a tourniquet|d[ae]\\w* (?:\\d+|cinco) (?:golpes|compresiones)|(?:mand|envi)\\w* a (?:alguien|una persona) a la (?:banqueta|calle|acera|entrada|esquina)",
  "keep " + WHO + " in (?:the )?fresh air|(?:take off|remove|loosen) anything tight|lean " + WHO + " forward|push (?:on|in) the (?:center|middle) of (?:the|his|her|their) chest",
  "help " + WHO + " use (?:it|(?:his|her|their|an?) (?:own )?(?:inhaler|epipen))|let " + WHO + " (?:keep )?(?:cough\\w*|breathe)",
  "ask " + WHO + "(?= ?[,:]| (?:how|what|where|if|to (?:cough|breathe))\\b)|ask how (?:they|he|she)",
  "ask (?:(?:the|your) )?(?:rest of (?:the|your) )?(?:crew|staff|team|guests|others|shop next door) (?:who|if|whether|for)",
  "(?:do not|don'?t) touch (?:him|her|them|the (?:person|victim)) until (?:the )?(?:power|electricity) is off",
  "(?:do not|don'?t) stop(?: cpr| compressions| pushing)? until (?:the |an? )?(?:paramedics?|ambulance|ems|help|firefighters)",
  // Spanish, without accents.
  "(?:empie[cz]|inici|comien[cz]|hag|continu|sig)\\w* (?:con )?(?:la |las |el )?(?:rcp|compresiones)",
  "(?:presion|aprie|empuj)\\w* (?:fuerte|firme|rapido)(?: y (?:fuerte|rapido))? en el (?:centro|medio) del pecho",
  "(?:mand|envi|pid)\\w* a (?:alguien|una persona|un companero) (?:por|a buscar|a traer) (?:un|el) " + AED,
  "(?:acuest|acost|recuest)\\w* (?:a la persona )?(?:boca arriba|de lado|de costado|de espaldas)",
  "(?:pong|volte|gir|coloqu)\\w* (?:a la persona )?(?:boca arriba|de lado|de costado)(?= (?:si|para que) (?:\\w+ ){0,2}(?:respir|vomit|respond))",
  "(?:muev|llev|saqu|sac)\\w* (?:a la persona )?al aire (?:fresco|libre)",
  "quit\\w* (?:(?:los|el|la|las|sus?) )?(?:anillos?|reloj|joyas|pulseras?|ropa)(?:,? (?:y|o) (?:(?:los|el|la|las|sus?) )?(?:anillos?|reloj|joyas|pulseras?|ropa))*",
  "(?:cubr|enfri|enjuag|levant)\\w* (?:la|el|su) (?:quemadura|herida|mano|brazo|pierna|piel)(?: con (?:un |una )?(?:trapo limpio|gasa|venda|agua (?:corriente|fresca|fria)))?",
  "ech\\w* agua (?:fresca|fria|corriente) (?:al|a la|en el|en la|sobre (?:el|la)) (?:brazo|mano|quemadura|piel|pierna|dedo|cara)",
  "que (?:l[oa]s?|le) (?:revis\\w*|vea\\w*|examin\\w*) (?:un|una|el|la|los|las) (?:medic|paramedic|doctor|ajustador|inspector|tecnic|electricist|bomber)\\w*",
  "cubr\\w* con (?:un |una )?(?:plastico limpio|gasa|venda)",
  "(?:revis|chec|cheq|fij|vea|vean|mir|vigil|asegur)\\w* (?:de )?(?:si|que) (?:(?:el|ella|la persona|todavia) )?(?:esta |sigue )?respir\\w*",
  "sig\\w* hasta que llegu\\w+ (?:la )?(?:ayuda|ambulancia)",
  "que se (?:siente|acueste|recueste)\\b(?! si)|llev\\w* (?:al (?:hospital|medico|doctor)|a (?:urgencias|emergencias))|(?:pon|pong)\\w* (?:el telefono|la llamada) en (?:altavoz|speaker)",
  "(?:levant|inclin)\\w* (?:la|el|su) (?:barbilla|menton|cabeza)(?: hacia atras)?|afloj\\w* (?:la |su )?ropa(?: apretada)?",
];

const OTHER_HELP = [
  "(?:reach|get to) (?:[\\w'-]+ ){0,4}pull station\\b[^.;:!?,]{0,30}, (?:then )?(?:pull|use|activate) it\\b(?: on (?:the|your) way out)?",
  "(?:keep|stop|prevent) (?:people|everyone|everybody|anyone|anybody|staff|guests|customers|others|them) from (?:going|getting|coming|walking|running) (?:back )?(?:in|inside)",
  "nothing (?:[\\w'-]+ ){0,4}is worth (?:going|running|heading|coming|getting) back(?: in(?:side)?)?(?: for)?",
  "open (?:(?:until|till|from) (?:\\d|noon|midnight|late)|now|today|24|late|\\d|daily|every day|weekends|(?:on )?" + DAY + ")",
  "(?:see|open|check) (?:the|its|their) (?:full|company) profile",
  "abr(?:e|en) (?:hasta las|de las|desde las|hoy|las 24|todos los dias|a las)|antes de (?:volver a )?(?:re)?abrir",
  "ask (?:them |each |the company )?(?:if|whether|about|for) (?:they|an?|their|the (?:price|cost|earliest|soonest)|emergency|same[- ]day|price|pricing)",
];

const HELP = new RegExp("\\b(?:" + [...FIRST_AID, ...OTHER_HELP].join("|") + ")\\b", "gu");

/** 911, getting out and staying out. */
const OUT_OR_911 =
  /\b911\b|\b(?:fire (?:department|crew)|firefighters?|operator|paramedics?|ambulance|bomberos|operador\w*|paramedicos?|ambulancia)\b|\b(?:get|stay|keep|go|move|walk|head|wait|leave|take|bring) (?:[\w'-]+ ){0,4}?(?:out|outside|away|back(?! (?:in|to))|clear)\b|\bleave (?:now|the (?:building|area|kitchen))\b|\bevacuat\w*|\b(?:sal|salg|saqu|sac|qued|manten|alej|esper)\w* (?:[\w'-]+ ){0,3}?(?:fuera|afuera|lejos|todos)\b|^\W*(?:do not|don'?t|never|no|nobody|nunca|nadie)\b/;

/** First aid, 911, getting out or staying out: all that is shown of a paragraph
 *  or a list after a sentence was cut from it. Expects plain text. */
export const helpsPeople = (text: string) => OUT_OR_911.test(text) || new RegExp(HELP.source, "u").test(text);

const NAMES_AED = new RegExp("\\b" + AED + "\\b");

/** Expects text that went through plain(). */
export function setHelpAside(text: string): string {
  const aid = " " + AID + " ";
  const words = NAMES_AED.test(text) ? text.replace(/\b(?:switch|turn|power) it on\b/g, aid) : text;
  return words.replace(HELP, aid).replace(/\btrained to use (?:it|one)\b/g, "trained");
}
