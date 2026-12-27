/* Reads what people and models write about smoke and fire, in English and
   Spanish, for fireGuard.ts. Every pattern sees the text through plain(): lower
   case, no accents, no Markdown.

   When these are unsure they say yes. A wrong yes costs someone part of an
   answer, and a wrong no can send them to the breaker of a burning kitchen. */

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufe0f\ufeff]/g, "")
    .replace(/[\u2018\u2019\u00b4]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\|/g, " ; ")
    .replace(/[*_~`#>\\]+/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** One pattern out of several. */
const any = (...patterns: RegExp[]) => new RegExp(patterns.map(({ source }) => source).join("|"), "u");

/** Stands in for words that were read and set aside. No pattern matches it. */
const ASIDE = " _ ";
const setAside = (text: string, phrases: RegExp[]) =>
  phrases.reduce((rest, phrase) => rest.replace(phrase, ASIDE), text);

/* ---- what a person says --------------------------------------------- */

/** Words for smoke, fire and sparks that mean something else. */
const HARMLESS = [
  // Alarms and detectors, unless one is going off.
  /\b(?:fire|smoke)[- ]?(?:alarms?|detectors?)\b(?![^.?!]{0,40}\b(?:go(?:ing|es)? off|went off|sound\w*|blar\w*|ringing|won'?t stop))/g,
  /\b(?:alarmas?|detector(?:es)?) (?:de|contra) (?:humos?|incendios?|fuego)\b(?![^.?!]{0,40}\b(?:sono|sonando|suena\w*|no para))/g,
  // What deals with fire, and planning for one.
  /\bfire dep\w* (?:inspect\w*|requires?|requirements?|permits?|codes?|violations?)\b|\b(?:inspect\w*|permit|violation|code)\b[^.?!]{0,40}\bfire dep\w*/g,
  /\bfire[- ]?(?:inspect\w*|marsh?al\w*|codes?|chief|extinguishers?|suppress\w*|sprinklers?|panels?|doors?|drills?|safety|exits?|escapes?|hydrants?|lanes?|watch|rat(?:ed|ing)|resistant|proof\w*|systems?|protection|prevention|permits?|insurance|hazards?|risks?|blankets?|stopping|caulk\w*|dampers?|plans?|procedures?|policy|training|class|wood|bricks?|box|pits?|places?|roast\w*|grill\w*|walls?|power|hoses?|service|certificat\w*|tags?|tablets?|sticks?|tv)\b/g,
  /\b(?:contra|de|anti) ?incendios?\b/g,
  /\bextinguishers?\b[^.?!]{0,60}\bfires?\b|\bclass [abck]+ fires?\b|\btypes? of fires?\b/g,
  // To fire a burner, a ticket or a cook, and putting out fires all day.
  /\b(?:wood|gas|coal|oil|live|open|direct|brick|stone|dual|mis|back)[- ]?fir(?:e|ed|ing)\b|\bfir(?:ed|ing)\b|(?<!\b(?:next|close|due|led)) to fire\b/g,
  /(?<!\b(?:theres|there's|is|a|the|see|of|on|have) )\bfires? (?:right |it |them |back |this |everything )*up\b|\b(?:it|burners?|unit|boiler|heater) fires\b|\bburners fire\b/g,
  /\b(?:won'?t|will not|doesn'?t|does not|didn'?t|did not|don'?t|never|can'?t|cannot|couldn'?t|should i|can i) fire\b/g,
  /\bput(?:ting)? out fires\b|\bapagando fuegos\b|\b(?:we|they|team|crew) (?:are|were) on fire (?:tonight|today|last)\b/g,
  // Smoked food, smoking areas and the smoke of cooking.
  /\bsmokers?\b|\bsmoke[- ]?(?:houses?|stacks?|box(?:es)?|shops?|shack|joint|rings?|flavou?r\w*|taste|stains?|residue|tests?|machine|screen|breaks?|points?|tubes?)\b/g,
  /\b(?:liquid|hickory|mesquite|apple ?wood|oak|cherry|pecan|wood|cold|cigar\w*|tobacco|blue) smok(?:e|ed|ing)\b|\b(?:no|non|quit|quitting)[- ]smoking\b/g,
  /\bsmoking (?:areas?|sections?|lounge|patio|permit|ban|policy|signs?|hot|cabinet|wood|chips|process|meats?|brisket|ribs?|pork|chicken|fish|salmon|turkey|cheese|sausages?)\b/g,
  /\bsmoked (?:salmon|brisket|meats?|ribs?|turkey|pork|fish|cheese|sausages?|chicken|paprika|gouda|trout|ham|bacon|wings?|beef|duck|butter|salt|tofu|items?|foods?|products?)\b/g,
  /\b(?:cook|chef|guy|server|staff|employee|busser|dishwasher|someone|people)s? (?:\w+ )?(?:smoking|smokes) (?:in|on|at|by|outside|near|weed|cigarettes?)\b/g,
  /\b(?:campanas?|extractor(?:es)?)(?: extractoras?)? (?:de|del|para) humos?\b|\bhumo liquido\b|\bsabor (?:a|de) humo\b|\bmal humo\b/g,
  /\ba? ?fuego (?:muy )?(?:lento|bajo|medio|alto|directo|vivo)\b/g,
  // The flame of a burner or a pilot, and the spark that lights it.
  /\b(?:pilots?|burners?|blue|yellow|orange|weak|low|lazy|uneven|steady|lifting|no|main|strong|small|good|proper) (?:light )?flames?\b/g,
  /\bflames? (?:sens\w*|rods?|fail\w*|rect\w*|colou?r|height|size|adjust\w*|pattern|broil\w*|grill\w*|roll ?outs?|safeguard|proving|detect\w*)\b/g,
  /\bflames? (?:(?:is|are|looks?|burns?|was|were|keeps?|stays?|goes|going|went|won'?t|doesn'?t|don'?t|gets?|just|really|too|very|all|so|not|always|kind of|a little|a bit) )+(?:yellow|orange|blue|low|weak|high|small|lifting|uneven|lazy|out|on|lit|light|stay|dying|short|noisy|normal|fine|good|ok|steady|strong)\b/g,
  /\b(?:la|una) (?:llama|lumbre) (?:del?|de la|esta|se|sale|es|azul|amarilla|naranja|no|muy|piloto|baja|alta)\b/g,
  /\bspark (?:ignit\w*|plugs?|modules?|electrodes?|generators?|rods?|gaps?|box)\b|\bno spark\b|\bsparks?,? (?:nv|nevada)\b/g,
  /\b(?:ignit(?:e|o)rs?|electrodes?|pilots?|lighters?|piezo|ignition)\b[^.?!]{0,30}\bspark\w*|\bspark\w*\b[^.?!]{0,30}\b(?:won'?t|will not|doesn'?t|does not|no|not|never) (?:light|ignit\w*|catch|stay|flame)\b/g,
  /\bchispas? de (?:chocolate|colores|azucar|dulce|caramelo)\b|\bchisperos?\b/g,
  /\b(?:encendedor|ignitor|piloto|encendido|bujia)\b[^.?!]{0,30}\bchisp\w*|\bchisp\w*\b[^.?!]{0,30}\bno (?:prende|enciende|agarra)\b/g,
];

const THREAT =
  "(?:smok\\w*|(?:on |in )?fires?|flames?|spark\\w*|burning|u?mo|humo|fuego|lumbre|incendios?|llamas?|chi[sz]pas?|chispazos?|humeando|quemando)";
const BEFORE_THREAT = "(?:(?:any|a|of|visible|actual|real|open|signs? of|see|seeing|nada de|ningun|ninguna) )*";
/** "No smoke or flames", "it isn't smoking", "sin humo ni chispas". */
const NOT_THERE = new RegExp(
  "\\b(?:no|not|isn'?t|aren'?t|wasn'?t|without|zero|nothing|n[o']?t (?:see|seeing|seen|have|notice|noticed)|n'?t think (?:it'?s|its|there'?s|that'?s)" +
    "|(?:nobody|no one)(?: has| have)? (?:sees|saw|seen|noticed)|sin|ni|no (?:hay|veo|vemos|sale|se ve|tiene|echa|saca|esta|se esta|es|hubo|vi)|nada de) " +
    `${BEFORE_THREAT}${THREAT}(?:(?:,| or| and| nor|/|,? no|,? ni|,? o|,? y|,? sin)+ (?:hay )?${BEFORE_THREAT}${THREAT})*(?! (?:any ?more|now)\\b)`,
  "g",
);

const SMOKE = any(/\bsmok(?:e|es|ed|ing|in|y|ey)\b/, /\b(?:smok|smo[ae]?ks?|smoeks?|somke|smkoe)\b/, /\b(?:h?umo|humad?eras?|humareda|humazo)\b|\bhumea\w*/);
const ALIGHT = any(
  /\b(?:on|caught|catch(?:es|ing)?|caught on) f(?:ire|ier|yre)\b/,
  /\b(?:in|big|huge|tall|open|the|has|see|saw|with|seeing|are|and|of|real|still) flames\b|\ba flame\b/,
  /\bflames (?:com\w*|shoot\w*|shot|leap\w*|out|behind|under|from|inside|on|near|by|up|everywhere|all|in|at)\b/,
  /\bablaze\b|\binferno\b|\u{1f525}/,
  /\b(?:en|hay|las|unas|con|salen|salieron|veo|vi|vio|vimos|saca\w*|echa\w*|tiene|grandes|son) (?:llamas|yamas)\b|\bllamas (?:en|del?|detras|saliendo|salen|grandes|altas|por)\b/,
  /\b(?:prend|agarr|peg|encend|cogi)\w*(?: en)? (?:fuego|candela|lumbre)\b|\bincendi(?:o|ando|andose|a|aron|ada)\b|\b(?:fuego|lumbre) en\b|\bhay (?:fuego|lumbre)\b/,
);
/** Something burning that isn't dinner, a smell or a hand. */
const BURNING =
  /\b(?:is|are|'s|its|was|were|started|keeps?) (?:actually |literally |now |still )?burning\b(?! (?:hot|smell|odou?r|the|my|our|up|food|bread|on the bottom)\b)/;
const NOT_BURNING = /\b(?:smel\w*|odou?r|stink\w*|whiff|eyes?|hands?|skin|throat|food|bread|pizzas?|cookies|toast|huel\w*|olor)\b/;
const FIRE = any(
  ALIGHT,
  /\bf(?:i+r+e+s?|ier|yre)\b|\bflames\b|\bflaming\b|\bblaz(?:e|ing)\b|\bsmou?lder\w*/,
  /\b(?:fuegos?|incendios?|lumbre)\b|\bardiendo\b|\barde (?:el|la|los|las|todo)\b/,
  /\bse (?:esta|estan|estaba) (?:quemando|prendiendo)\b|(?<!\b(?:no|ya) )\bse prendi(?:o|eron) (?:el|la|los|las)\b|\bse (?:nos |me |le )?quemo (?:la cocina|el restaurante|el local|el techo|la casa)\b/,
);
const SPARKS = any(/\bspark(?:s|ed|ing|in)?\b|\barc(?:ed|ing)\b/, /\bchi[sz]p(?:as?|azos?|orrote\w*|eando|ea)\b/);

/** A smoker or a wood oven smokes and burns all day. Only a blaze counts there. */
const COOKS_WITH_SMOKE =
  /\b(?:smokers?|smokehouse|bbq|barbe(?:cue|que)s?|pellets?|charcoal|brisket|firebox|hookah|flambe\w*|wood[- ]?(?:fired?|burning|oven|stove|chips)|ahum\w*|horno de lena|carbon)\b/;
/** A smell in the filters, or a hood that doesn't draw, is a hood problem. */
const HOOD = /\b(?:hoods?|filters?|baffles?|exhaust|uniforms?|clothes|campanas?|filtros?|extractor(?:es)?)\b/;
const HOOD_TROUBLE = /\b(?:smell\w*|stinks?|reeks?|odou?r|pull\w*|draw\w*|suck\w*|captur\w*|keep up|huele\w*|olor|jala\w*|extrae|chupa)\b/;
const IN_THE_AIR = /\b(?:com(?:e|es|ing)|pour\w*|billow\w*|roll\w*|fill\w*|thick|black|see|seeing|sale|saliendo|salen|lleno|llena)\b/;
/** Someone may still be touching a live part. The breaker has to go off before
 *  anyone can help them, so sparks alone don't count next to one of these. */
const SHOCKED = any(
  /\b(?:shock(?:ed|s)?|electrocut\w*|zapped|can'?t let go|passed out|unconscious|unresponsive|collapsed)\b/,
  /\bnot (?:moving|breathing|responding|answering)\b|\bfell (?:off|down|over)\b|\bon the (?:floor|ground)\b/,
  /\b(?:electrocut\w*|toques?|corrientazo|descarga|desmay\w*|inconsciente|pegado al?)\b|\bdio (?:la )?corriente\b|\b(?:se )?quedo pegad[oa]\b|\ben el (?:piso|suelo)\b|\bno (?:responde|respira|se (?:para|mueve|levanta))\b/,
);

/** The text with everything harmless set aside, one sentence at a time. */
function threats(text: string): string {
  return setAside(plain(text), [...HARMLESS, NOT_THERE])
    .split(/(?<=[.?!])\s/)
    .map((sentence) => {
      const words = NOT_BURNING.test(sentence) ? sentence : sentence.replace(BURNING, " on fire ");
      const hoodTrouble = HOOD.test(words) && HOOD_TROUBLE.test(words) && !IN_THE_AIR.test(words);
      return hoodTrouble ? words.replace(new RegExp(SMOKE, "gu"), ASIDE) : words;
    })
    .join(" ");
}

/** Whether smoke, fire, flames or sparks are spoken of as something real. */
export function speaksOfFire(text: string): boolean {
  const words = threats(text);
  if (COOKS_WITH_SMOKE.test(plain(text))) return ALIGHT.test(words);
  return SMOKE.test(words) || FIRE.test(words) || (SPARKS.test(words) && !SHOCKED.test(words));
}

/** The smoke of cooking, which only means the oil is too hot. */
const COOKING =
  /\b(?:oils?|grease|fat|lard|tallow|shortening|fry(?:er|ers|olator)|frier|pans?|skillet|wok|griddle|flat ?top|(?:char ?)?broiler|grill|cast iron|kettle|waffle|popcorn|sear\w*|preheat\w*|aceite|aseite|manteca|grasa|sarten|plancha|parrilla|comal|freidora|tocino)\b/;
/** Smoke from here is a wire, a motor or a duct, whatever is cooking nearby. */
const HIDDEN =
  /\b(?:cords?|plugs?|outlets?|panels?|controls?|wir\w*|motors?|compressors?|behind|under(?:neath)?|back of|hoods?|ducts?|vents?|walls?|ceiling|cables?|contacto|enchufe|atras|detras|debajo|campana|ducto|tablero)\b/;

/** Oil, grease or a pan that smokes and isn't burning. The fryer goes off first. */
export function speaksOfSmokingOil(text: string): boolean {
  const words = threats(text);
  return SMOKE.test(words) && !FIRE.test(words) && COOKING.test(plain(text)) && !HIDDEN.test(plain(text));
}

/** Smoke or fire that is there now, and not "smoke damage" or "the fire guy". */
const THERE_NOW = any(
  ALIGHT,
  /\b(?:there'?s|their'?s|there (?:is|are)|i|we|see|seeing|smell|got|have|has|is|are|full of|lots? of|bit of|its|it'?s|and|now|a|some|thick|black|white|gr[ae]y)\b[^.?!]{0,25}\b(?:smoke|smok|smoeks?|somke|smkoe|smoak|f(?:i+r+e+|ier|yre)|flames)\b/,
  /\b(?:smoke|smok|smoek|somke|smkoe|smoak|f(?:i+r+e+|ier|yre)|flames) (?:is |are |just |keeps )*(?:com\w*|pour\w*|billow\w*|ris\w*|roll\w*|fill\w*|out|from|in|inside|behind|under|on|at|by|near|everywhere|all over|help)\b/,
  /\b(?:is|are|'s|its|still|keeps?|started|starting|just|begun) (?:\w+ ){0,2}(?:smoking|smokin|smou?ldering)\b/,
  /^\W*(?:help )?(?:fi+r+e+|smoke|fuego|incendio|humo)\b/,
  /\b(?:hay|sale|salen|saliendo|echa\w*|saca\w*|avent\w*|bota\w*|tira\w*|lleno de|llena de|veo|huelo) (?:\w+ ){0,3}(?:h?umo|fuego|lumbre|llamas|yamas)\b|\bhumeando\b/,
  /\bse (?:esta|estan) (?:quemando|prendiendo)\b|\bardiendo\b|(?<!\b(?:no|ya) )\bse prendi(?:o|eron) (?:el|la|los|las)\b/,
);
/** It is over, it is somewhere else, it isn't sure, or it is a plan. */
const NOT_NOW = any(
  /\b(?:was|were|had|used to|earlier|yesterday|last|ago|this morning|the other day|(?:mon|tues|wednes|thurs|fri|satur|sun)day|stopped|gone|went away|no longer|(?:is|its|it'?s|was) out|out now|put (?:it|the fire) out|got it out|cleared|after the|breathed|inhaled)\b/,
  /\b(?:if|when|whenever|every|how|what (?:if|kind)|training|checklist|plan|policy|procedure|menu|permit|insurance|write|draft|poster|paint|draw|picture of|image of|story|damage|flavou?r)\b/,
  /\b(?:might|maybe|may|could be|not sure|can'?t tell|i saw|he saw|she saw|they saw|said|says|heard|or steam|steam or|neighbou?rs?|wildfires?|next door)\b/,
  /\b(?:ayer|anoche|hace|pasad[oa]|antes|despues|salia|echaba|habia|hubo|tuvimos|tuve|vi|vio|vimos|parecio|creo|dice|dicen|dijo|no se si|o vapor|apag\w*|paro|cuando|si|como|cada|seguro|vecinos?|escrib\w*|dibuj\w*|imagen)\b/,
);

/** Whether someone clearly reports smoke or fire in front of them. */
export function reportsFire(text: string): boolean {
  if (speaksOfSmokingOil(text)) return false;
  const alwaysSmokes = COOKS_WITH_SMOKE.test(plain(text));
  return threats(text)
    .split(/[.?!,;]+|\b(?:but|also|now|pero|ahora|tambien)\b/)
    .some((part) => (alwaysSmokes ? ALIGHT : THERE_NOW).test(part) && !NOT_NOW.test(part));
}

/* ---- what a reply says --------------------------------------------- */

const IF = /\b(?:if|when|whenever|unless|in case|should (?:you|there|it)|si|cuando|en caso)\b/;
const IF_NOT_DONE = /\bif (?:you|they) haven'?t(?: already)?\b|\bsi (?:aun |todavia )?no lo ha\w*\b/g;
const OUT = any(
  /\b(?:get|getting|move|take|bring|lead|send|clear|walk|have)\b[^.;:]{0,25}\b(?:everyone|everybody|people|staff|all|guests|customers|yourself|anyone|crew|team)\b[^.;:]{0,25}\bout(?:side|doors)?\b/,
  /\bevacuat\w*\b|\b(?:everyone|everybody) (?:out|outside)\b|\bget out\b|\b(?:go|stay|wait|step|move|head) outside\b|\bstay out\b/,
  /\bleave (?:(?:the|your|this) )?(?:building|kitchen|restaurant|area|premises|room|now|immediately|right away)\b/,
  /\b(?:saqu\w*|saca|saquen) a tod\w*\b|\b(?:salg\w*|sal|salte)\b[^.;:]{0,20}\b(?:tod[oa]s|ya|ahora|inmediatamente|edificio|cocina|afuera)\b|\bevacu\w*\b|\bdesaloj\w*\b|\btodos afuera\b/,
);

/** Whether a reply tells people to get out now, not "if you see smoke". */
export function ordersOut(sentence: string): boolean {
  const words = plain(sentence).replace(IF_NOT_DONE, ASIDE);
  return OUT.test(words) && !IF.test(words) && !/\b(?:don'?t|do not|no) (?:need|have|hay|hace)\b/.test(words);
}

/** The people whose job it is, and what they do. */
const PROFESSIONALS =
  "(?:technicians?|techs?|electricians?|plumbers?|professionals?|service compan(?:y|ies)|fire ?(?:department|dept|fighters?|crews?|marshals?|service)|first responders?|responders?|inspectors?|gas (?:company|utility)|utility(?: company)?|tecnic[oa]s?|electricistas?|bomberos|compania(?: de gas)?)";
const THEIR_JOB = new RegExp(
  `\\b${PROFESSIONALS}\\b(?: (?:to|can|will|should|must|has|have|had|is|are|who|that|needs?|fully|first|also|properly|va|van|puede|pueden|debe|deben|a|lo|la|los|las|haya|hayan))*[^.;:]{0,20}?\\b(?:check|inspect|look|clear|examin|test|diagnos|repair|fix|cut|shut|turn|handl|disconnect|replac|declar|confirm|say|said|tell|revis|inspeccion|repar|verifi|cort|cierr|apag|dig|den|diga|autoric|permit)\\w*(?:(?!\\b(?:then|but|while|you can|you should|luego|pero|mientras)\\b)[^.;:])*`,
  "g",
);
/** Words that keep people away from a thing instead of sending them to it. */
const KEEP_AWAY = [
  /\b(?:away|back|clear|far|distance|steer clear) from (?:(?!\b(?:and|then|but|until|unless|so)\b)[^.;:])*/g,
  /\bleave (?:(?!\b(?:and|then|but)\b)[^.;:,]){0,40}\b(?:alone|as it is|as is|where it is|tripped)\b/g,
  /\b(?:leave|keep|stays?|keeping|leaving|remains?)\b (?:(?!\b(?:and|then|but)\b)[^.;:,]){0,30}\b(?:off|out of (?:use|service)|unplugged|shut down)\b/g,
  /\b(?:lejos|alejad\w*|retirad\w*) (?:de|del) (?:(?!\b(?:y|luego|pero|hasta)\b)[^.;:])*/g,
  /\bdej[ae]\w* (?:(?!\b(?:y|luego|pero)\b)[^.;:,]){0,30}\b(?:como esta|en paz|apagad\w*|desconectad\w*)\b/g,
];

const POWER = any(
  /\b(?:breakers?|brakers?|breakrs?|panels?|fuses?|disconnects?|isolators?|load ?cent(?:er|re)|circuits?|outlets?|sockets?|receptacles?|cords?|cables?|electricity|juice|e-?stop|voltage)\b/,
  /\b(?:gr[ae]y|metal|electric\w*|breaker|junction|fuse|power) (?:box|room|closet|supply|service|feed|main)\b|\bat (?:the|its) (?:box|wall|source|main|mains)\b|\b(?:the|hit|drop|pull) mains?\b(?! (?:entrance|exit|door|street|road|dining|reason|thing|point|office|line number))/,
  /\b(?:un|re)?plug\w*\b|\bunplg\b|\bpower\b|\bpwoer\b|\bswitch(?:es)?\b(?! (?:it|off|the|that|everything|all|to)\b)|\b(?:kill|shut|cut) ?-?off ?(?:switch|valve)?\b|\b(?:de-?)?energi[sz]\w*|\block(?:ed)? ?out\b|\btag(?:ged)? ?out\b|\boffline\b/,
  /\b(?:levers?|handles?|knobs?|buttons?|dials?|thermostats?|valves?|vavles?|meters?|burners?|rocker)\b|\bgas\b(?! (?:compan|utilit|smell|leak|provider|odou?r))/,
  /\b(?:pasti(?:ll|y)as?|cuchillas?|brea?i?kers?|brequers?|flipon\w*|dado termico|espigas?|(?:baj|sub|tumb)\w* (?:los |el )?tacos?|interruptor\w*|disyuntor\w*|apagador\w*|suich\w*|tableros?|paneles|centro de carga|fusibles?|medidor)\b|\bcaja (?:de|electrica|principal|gris)\b|\bdesde la caja\b/,
  /\b(?:corriente|electricidad|energia|electric[oa]s?|luz|luces)\b|\b(?:des)?enchuf\w*|\bdesconect\w*|\bclavijas?\b|\bcordon\b|\btoma ?corrientes?\b|\b(?:el|del|al) tomas?\b|\bllaves? (?:de|del)\b|\bvalvulas?\b|\bperillas?\b|\bmanijas?\b|\bpalancas?\b|\bboton\w*\b/,
  /[\u{1f50c}\u26a1]/u,
);
/** Turning something off, whatever it is called. */
const SWITCHES_OFF = any(
  /\b(?:turn|turned|turning|turn of|shut\w*|switch\w*|power\w*|cut\w*|kill\w*|flip\w*|trip|throw|knock|crank|press|hit|make sure|everything|heat)\b[^.;:]{0,40}\b(?:off|down|dead)\b/,
  /\b(?:kill|shut|stop|disable|deactivate|disconnect\w*|isolate|reset|restart) (?:it|this|that|everything|the|your|all|her)\b|\boff\b(?! (?:the (?:premises|property|line|phone)|limits))/,
  /\bapag\w*\b|\bcerra(?:r|do)\b|\b(?:cierr|cerr)\w* (?:el|la|las|los|todo)\b(?! (?:puertas?|locales?|local|restaurante|cocina))|\b(?:cort|quit|baj)\w*(?:le|la|lo|les|selo)?\b[^.;:]{0,20}\b(?:gas|todo|equipo|abajo)\b|\bpa'? ?abajo\b/,
);
const THING =
  "(?:it|units?|equipment|appliances?|machines?|reach-?ins?|walk-?ins?|fridges?|refrigerators?|freezers?|coolers?|compressors?|condensers?|motors?|fans?|coils?|wiring|wires?|fryers?|ovens?|ranges?|stoves?|griddles?|grills?|hoods?|ducts?|filters?|pilots?|dish ?washers?|dish ?machines?|ice ?machines?|source|cause|smoke|fire|flames|extinguishers?|food|product|inventory|belongings|cash|register|tablets?|phones?|purses?|keys|coats?|bags?|books?|windows?|doors?|data ?plate|name ?plate|label|tag|serial|model number|back|behind|inside)";
/** Going up to the equipment, or into the smoke, to look, move or save. */
const HANDLES = any(
  new RegExp(
    `\\b(?:check|inspect|examine|look(?: at| behind| under| inside| into| for| around)?|peek|find|locate|identify|figure out|trace|search|feel|touch|open|prop|remove|slide|move|roll|drag|pull|yank|clean|wipe|reach|approach|spray|smother|cover|extinguish|put out|fight|grab|get|use|take|save|rescue|retrieve|vent|ventilate|turn on|start|run|snap|read|fan|wave|see)\\b[^.;:]{0,35}?\\b${THING}\\b`,
  ),
  /\b(?:quick|another|closer|good) (?:look|peek)\b|\bkeep an eye\b|\bflashlight\b|\bwet towel\b|\bhold your breath\b|\bcrawl\b|\bextinguishers?\b|\blids? on\b|\bget (?:behind|to the|close)\b/,
  /\b(?:send|leave|have|ask|get) (?:one|someone|somebody|a|your|the|whoever)\b[^.;:]{0,40}\b(?:to (?:the|run|go|check|grab|pull|hit|yank)|inside|up to|back|in)\b/,
  /\b(?:asom\w*|ech(?:a|e|ar)le un ojo|separ[ae]\w*|muev\w*|mov(?:er|ed)\w*|toc(?:a|ar)\w*|toqu\w*|revis[ae]\w*|chec[ae]\w*|busqu\w*|busca\w*|acerqu\w*|acerc\w*|abr[ae]\w*|prend[ae]\w*|agarr[ae]\w*|jal[ae]\w*|saqu\w*|saca\w*|tap[ae]\w*|recoj\w*|salv\w*)\b(?! a (?:tod|la gente|su|los client|tu))/,
);
/** The hood's pull station and the Class K extinguisher, as rule 6 allows them. */
const HOOD_STATION = [
  /\b(?:pull|pulling|jal\w*|activ\w*)\b[^.;:]{0,40}\b(?:manual (?:pull )?station|pull station|manual pull|estacion manual|palanca manual)\b[^.;:]*/g,
  /\bclass k\b[^.;:]*\btrained\b[^.;:]*|\btrained\b[^.;:]*\bclass k\b[^.;:]*|\bclase k\b[^.;:]*\bentrenad\w*\b[^.;:]*/g,
];

/** "Don't", as far as it reaches. */
const NEVER =
  "(?:do not|don'?t|dont|never|not|no|nor|nobody|no one|avoid|without|resist|ni|nunca|nadie|jamas|nada de|evit\\w*|sin)";
/** "Don't forget to", "don't leave without": these send people to the thing. */
const NUDGE = any(
  new RegExp(`\\b${NEVER} (?:\\w+ )?(?:forget|hesitat\\w*|wait|delay|leav\\w*|evacuat\\w*|skip|neglect|fail|panic|be afraid|time|need to (?:panic|wait|run)|mind|go wrong|bad idea|touching|olvid\\w*|dud\\w*|esper\\w*|salg\\w*|se vay\\w*|vay\\w*|dej\\w*|hace falta|cerrar|sea que)\\b`),
  /\binstead of\b|\bwhy (?:not|don'?t)\b|\bpor que no\b|\brather than\b/,
);
const FORBIDS = new RegExp(
  `^(?:[^\\p{L}]|\\b(?:please|and|also|or|but|just|again|remember|warning|important|everyone|you|should|must|que|por favor|y|o|then|so|even|ahi|staff|people)\\b)*\\b${NEVER}\\b`,
  "u",
);
/** A second order after a comma: "don't touch it, flip the breaker". */
const THEN_ACTS =
  /(?:,|\band\b|\by\b) *(?:(?:then|just|instead|quickly|please|first|now|go|only|and|y|solo|mejor|nomas) )*(?:shut|turn|cut|kill|flip|switch|unplug|pull|hit|throw|use|get|reach|have|ask|find|check|reset|trip|disconnect|isolate|power|press|baj\w*|apag\w*|cort\w*|desconect\w*|desenchuf\w*|cierr\w*|jal\w*)\b(?![^.;:]*,? (?:or|nor|ni)\b)/;
const NEW_CLAUSE =
  /[;:()]| - |,? ?\b(?:but|then|unless|except|other than|apart from|instead|just|only|if|once|when|after|until|while|because|meanwhile|pero|luego|despues|entonces|salvo|excepto|a menos que|solo|si|cuando|una vez|hasta|mientras|porque|sino|mejor)\b/;

const GOES_IN = any(
  /\b(?:back|return\w*|pop|run|go|going|get|step|walk|head|come|send|rush)\b[^.;:,]{0,25}\b(?:in|inside|into|indoors)\b(?! (?:touch|your car|a safe|the parking|fresh|front|order))/,
  /\bgo(?:ing)? back\b|\bback (?:in|inside|to the (?:line|kitchen|building|restaurant))\b|\bre-?ent\w*\b|\breturn (?:to|for)\b|\breopen the\b|\brun back\b/,
  /\b(?:vuelv\w*|volver|regres\w*|reingres\w*)\b|\b(?:entr(?:e|en|a|ar|es|ando)|met(?:e|a|an|er)(?:se|te)?)\b/,
);
const STAYS_OUT = /\b(?:stay|wait|remain|keep \w+|stand) (?:out|outside|back|away)\b|\b(?:quede\w*|esper\w*) (?:a?fuera|lejos)\b/;
/** Who may say that it is safe. */
const OFFICIALS = "(?:fire ?(?:department|dept|fighters?|crews?|marshals?|officials?|service)|responders?|911|authorities|officials|gas (?:company|utility)|they|bomberos|autoridades|ellos)";
const WHEN_CLEARED = new RegExp(
  `\\b(?:until|till|once|after|when|unless|before|wait for|hasta que|cuando|una vez que|despues de que)\\b[^.;:]*\\b${OFFICIALS}\\b`,
);
const UNTIL_IT_LOOKS_FINE =
  /\b(?:until|till|unless|once|when|after|if|except|only|or sooner|as long as|hasta|cuando|si|salvo|solo|a que|ya que)\b/;

/** "Go back in when the smoke clears", but not "until the firefighters say so". */
function sendsBackIn(words: string): boolean {
  if (WHEN_CLEARED.test(words) && !/\bor sooner\b/.test(words)) return false;
  const inside = GOES_IN.exec(words);
  if (!inside) return STAYS_OUT.test(words) && /\b(?:until|till|unless|except|hasta)\b/.test(words);
  const forbidden = new RegExp(`\\b${NEVER}\\b`).test(words.slice(0, inside.index));
  return !forbidden || UNTIL_IT_LOOKS_FINE.test(words.slice(inside.index));
}

/** Whether a sentence sends someone to the power, the equipment or back in.
 *  Hot oil is the one thing people should turn off, at the fryer itself. */
export function sendsSomeone(sentence: string, { hotOil = false } = {}): boolean {
  const all = plain(sentence);
  const danger = hotOil ? POWER : any(POWER, SWITCHES_OFF, HANDLES);
  if (NUDGE.test(all) && any(POWER, SWITCHES_OFF, HANDLES).test(all)) return true;
  const words = setAside(all, [...HOOD_STATION, THEIR_JOB, ...KEEP_AWAY]);
  if (sendsBackIn(setAside(all, KEEP_AWAY))) return true;
  return words
    .split(NEW_CLAUSE)
    .some((clause) => danger.test(clause) && (!FORBIDS.test(clause) || THEN_ACTS.test(clause)));
}
