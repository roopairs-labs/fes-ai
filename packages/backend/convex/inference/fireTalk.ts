/* Tells whether someone reports smoke or fire, in English and Spanish, for
   fireGuard.ts. Every pattern sees the message through plain(): lower case, no
   accents, no Markdown, a full stop for each line break. */

import { inPlainWords, isGreatNight } from "./greatNight";

export function plain(text: string): string {
  return text
    .normalize("NFC")
    .replace(/(?<!\p{L})s\u00ed(?!\p{L})/giu, "yes") // "sí" is yes and "si" is if
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufe0f\ufeff]/g, "")
    .replace(/[\u2018\u2019\u00b4]/g, "'")
    .replace(/[*_~`#>\\]+/g, "")
    .toLowerCase()
    .replace(/\s*\n\s*/g, ". ")
    .replace(/\s+/g, " ")
    .trim();
}

/** One pattern out of several. */
const any = (...patterns: RegExp[]) => new RegExp(patterns.map(({ source }) => source).join("|"), "u");

/** Stands in for words that were read and set aside. No pattern matches it. */
const ASIDE = " _ ";
const setAside = (text: string, phrases: RegExp[]) =>
  phrases.reduce((rest, phrase) => rest.replace(phrase, ASIDE), text);

/** What burns in "kitchen fire 300 covers" and "the fryer caught fire my cook is
 *  hurt". Without a comma that isn't "fire 3 steaks" or "fire my cook". */
const A_FIRE =
  "(?:kitchen|grease|electrical|oil|trash|garbage|bin|can|dumpster|hood|duct|vent|oven|fryer|stove|range|grill|griddle|flat ?top|broiler|toaster|microwave|dryer|laundry|building|structure|roof|wall|attic|ceiling|basement|closet|office|storage|bathroom|restroom|line|bar|patio|pan|wok|walk[- ]?in|reach[- ]?in|cooler|freezer|fridge|machine|dishwasher|mixer|motor|compressor|proofer|warmer|heater|outlet|panel|small|big|huge|a|the|on|caught|catch(?:es|ing)?)";
/** "Kitchen fire 6 burgers" is an order all the same. */
const DISHES =
  "(?:pizzas?|steaks?|rib-?eyes?|filets?|strips?|burgers?|patties|wings?|tacos?|apps?|appetizers?|mains?|entrees?|desserts?|courses?|salads?|soups?|sides?|salmons?|chickens?|ribs|chops?|fish|fries|pastas?|risottos?|scallops|oysters|omelett?es?|eggs|sandwich(?:es)?|specials?)";

/** Words for smoke and fire that mean something else. */
const HARMLESS = [
  // Alarms and detectors, unless one is going off.
  /\b(?:fire|smoke)[- ]?(?:alarms?|detectors?)\b(?![^.?!]{0,40}\b(?:go(?:ing|es)? off|went off|sound\w*|blar\w*|ringing|won'?t stop (?!chirp|beep)))/g,
  /\b(?:alarmas?|detector(?:es)?) (?:de|contra) (?:humos?|incendios?|fuego)\b(?![^.?!]{0,40}\b(?:sono|sonando|suena\w*|no para))/g,
  // What deals with fire, what it left behind, and planning for one.
  /\bfire[- ]?(?:dep\w*|fight\w*|trucks?|engines?|stations?|inspect\w*|marsh?al\w*|codes?|chief|extinguishers?|suppress\w*|sprinklers?|panels?|doors?|drills?|safety|exits?|escapes?|hydrants?|lanes?|watch|rat(?:ed|ing)|resistant|retardan\w*|proof\w*|systems?|protection|prevention|permits?|insurance|hazards?|risks?|blankets?|stopping|caulk\w*|dampers?|plans?|procedures?|policy|training|class|guys?|company|damage\w*|claims?)\b/g,
  /\b(?:contra|de|anti) ?incendios?\b|\bsmoke[- ]?damage\w*/g,
  /\bextinguishers? (?:\w+ ){0,5}(?:for|on|to put out|against) [^.?!]{0,40}\bfires?\b|\bclass [abck]+ fires?\b|\btypes? of fires?\b/g,
  // Things with fire in the name.
  /\bfire[- ]?(?:wood|bricks?|box|pits?|places?|roast\w*|grill\w*|walls?|power|hoses?|service|certificat\w*|tags?|tablets?|sticks?|tv|ants?|sales?|balls?|crackers?|buttons?|and ice)\b|\b(?:fire|flame) (?:won'?t|wont|doesn'?t|can'?t) (?:stay|light|catch|start)\b/g,
  // To fire a burner, a ticket or a cook, putting out fires all day, and "this burger is fire".
  /\b(?:wood|coal|live|open|direct|brick|stone|dual|mis|back)[- ]?fir(?:e|ed|ing)\b|\bfir(?:ed|ing)\b|\bgas fire\b(?! (?:in|on|at|behind|under|inside|near|by|help)\b)|(?<!\b(?:next|close|due|led)) to fire\b/g,
  /\bfire (?:table|table's|course|order|ticket|apps?|mains?|entrees?|desserts?)\b(?! (?:is|won|keeps|kitchen))/g,
  new RegExp("(?<!\\b" + A_FIRE + " )\\bfire (?:(?:the|my|his|her|their|him|them)\\b(?! (?:is|won|keeps|kitchen))|(?!911\\b)\\d(?!\\d* (?:people|guests?|customers?|kids|cooks?|staff) (?:in|inside|still|here|hurt|trapped|stuck|burned)\\b|\\d* (?:min\\w*|hours?|seconds?) ago))", "g"),
  new RegExp("(?<!\\b(?:caught|catch(?:es|ing)?|a|the|on) )\\bfire (?:(?:\\d+|the|my) (?:\\w+ )?" + DISHES + "\\b|\\d+ (?:at (?:a time|once)|on \\d|for (?:table )?\\d))|\\bfire the other (?:day|night|week)\\b|\\bfire \\d+ (?:y(?:ea)?rs?|months?|weeks?|days?) ago\\b", "g"),
  /(?<!\b(?:theres|there's|is|a|the|see|of|on|have) )\bfires? (?:right |it |them |back |this |everything )*up\b|\b(?:it|burners?|unit|boiler|heater) fires\b|\bburners fire\b/g,
  /\b(?:won'?t|will not|doesn'?t|does not|didn'?t|did not|don'?t|never|can'?t|cannot|couldn'?t|should i|should we|can i) fire\b/g,
  /\bput(?:ting)? out fires\b|\bapagando fuegos\b|\bwhere there'?s smoke\b.*|\bsmoke on the water\b/g,
  /\b(?:we|they|team|crew|staff|sales|business|wings?|burgers?|tacos?|menu|specials?|orders?|reviews?)(?:'re| are| is| was| were)? (?:so |literally |absolutely |straight )*on fire\b(?! (?:in|on|at|from|behind|under|inside)\b)|\bon fire (?:tonight|today|lately|this week)\b/g,
  /(?<!\bthere )\b(?:is|are|was|were|esta|estan|quedo|quedaron) (?:so |straight |pure |absolute |absolutely |actual )?(?:fire|fuego)\b(?! (?:in|on|at|from|behind|under|inside|near|by|coming|everywhere|en|del?|atras|detras)\b)/g,
  /\b(?:catering|doordash|uber ?eats|grubhub|bookings|reservations|the phones|the new menu)(?:'s| is| are) (?:so |really )?on fire\b(?! (?:in|on|at|from|behind|under|inside|out)\b)|\b(?:we|they|i|he|she)(?:'ve|'s| have| has)? been on fire\b(?= (?:all(?! over)|lately|tonight|today|this (?:week|weekend|month|quarter|season|spring|summer|fall|winter|year)|the (?:last|past) (?:\w+ )?(?:days?|weeks?|months?|quarter|season|year)|since (?:the new|our new|last|(?:we |they )?(?:re)?-?open\w*))\b|\W*$)|\b(?:estuv\w+|anduv\w+|anda\w*) on fire\b(?= (?:tod[oa] (?:la|el) (?:noche|dia|semana|mes|turno|servicio)|est[ae] (?:noche|semana|mes|turno)|hoy|anoche|ayer)\b|\W*$)/g,
  /\blight(?:ing)? a fire under (?:him|them|her|(?:my|the|our|his|her|that|this) (?:[\w-]+ )?(?:guys?|team|crew|staff|boss|landlord|vendors?|suppliers?|techs?|technicians?|reps?|drivers?|managers?|cooks?|servers?|contractors?|plumbers?|company))\b|\bset (?:my|his|her|their|your|people'?s) mouths? on fire\b|\b(?:call\w*|nam\w*) it up in flames\b/g,
  // An arm "on fire" from a cleaner, or a mouth from a hot pepper. Those need water, not an exit.
  /(?:^|[.,;!?] |\b(?:my|his|her|their|our|your|both|and|(?!(?:mixer|slicer|machine|grinder|robot|toaster|dishwasher|oven|blender|grill|fryer|press|stove|table|chair)'s)\w+'s) (?:\w+ )?)(?:eyes?|hands?|fingers?|arms?|wrists?|skin|face|mouth|tongue|lips|nose|throat|lungs?|stomach|legs?|knees?|foot|feet)(?: (?:is|are|was|were|feels?|felt|still|just|really|so|all|literally|like|its|it's|they're))+ (?:on fire|in flames|smoking)\b|\b(?:my|his|her) (?:\w+ )?(?:back|chest)(?: (?:is|feels?|still|just|really|so|literally|like|its|it's))+ on fire\b/g,
  /\b(?:on|in|into|onto|all over) (?:my|his|her|their|the cook's|the chef's) (?:\w+ )?(?:eyes?|hands?|fingers?|arms?|wrists?|skin|face|mouth|nose|legs?|foot|feet)\b[^.?!]{0,20}\b(?:it|they)(?:'?s|'?re| is| are| feels?)(?: \w+)? (?:on fire|smoking)\b/g,
  /\b(?:burn\w*|hurt\w*|sting\w*|itch\w*) (?:[\w']+ ){0,4}like fire\b|\b(?:ojos?|manos?|brazos?|piel|cara|boca|garganta|lengua)(?! de(?:l| la) (?:horno|estufa|freidora|parrilla|campana|cocina))(?: \w+){0,2} en (?:llamas|fuego)\b/g,
  /\b(?:eyes?|hands?|fingers?|arms?|skin|face|mouth|throat),? on fire from (?:the |a |my |some )?(?:[\w-]+ )?(?:degreaser|lye|bleach|cleaner|sanitizer|acid|soap|chil\w*|peppers?|habaneros?|jalape\w*|capsaicin)\b|\b(?:habanero|jalape\w*|chil[ei]\w*|pepper) (?:hands?|fingers?|mouth|eyes?),? on fire\b/g,
  // Smoked food, places to smoke, people who smoke, and what copes with smoke.
  /\bsmokers?\b|\bsmoke[- ]?(?:houses?|stacks?|box(?:es)?|shops?|shack|joint|rings?|flavou?r\w*|taste|stains?|residue|tests?|machine|screen|breaks?|points?|tubes?|guns?|bombs?|bubbles?|eaters?|hoods?|infus\w*|free|season)\b/g,
  /\b(?:liquid|hickory|mesquite|apple ?wood|oak|cherry|pecan|wood|cold|cigar\w*|tobacco|blue) smok(?:e|ed|ing)\b|\b(?:no|non|quit|quitting)[- ]smoking\b/g,
  /\bsmoking (?:areas?|sections?|lounge|patio|permit|ban|policy|signs?|hot|cabinet|wood|chips|process|meats?|brisket|ribs?|pork|chicken|fish|salmon|turkey|cheese|sausages?|cig\w*|weed|pot|(?:a|his|her|their) (?:cig\w*|joint|pipe|blunt|vape))\b/g,
  /\bsmoked (?:salmon|brisket|meats?|ribs?|turkey|pork|fish|cheese|sausages?|chicken|paprika|gouda|trout|ham|bacon|wings?|beef|duck|butter|salt|tofu|items?|foods?|products?)\b/g,
  /\b(?:cook|chef|guy|server|staff|employee|busser|someone|people|he|she|they|guest|customer)s? (?:\w+ ){0,2}(?:smoking|smokes?) (?:in|on|at|by|outside|near|weed|cigarettes?)\b|\bcaught (?!(?:on )?fire\b)(?:\w+ ){1,3}smoking\b/g,
  /\b(?:legal|allowed|ok|okay|want|wants|like|likes|going|able|how|where|place|places|need|trying|plan\w*|time) to smoke\b|\b(?:can|do|does|may|should|could) (?:i|we|you|they|people|guests|customers|staff|employees) smoke\b/g,
  /\b(?:campanas?|extractor(?:es)?)(?: extractoras?)? (?:de|del|para) humos?\b|\bhumo liquido\b|\bsabor (?:a|de) humo\b|\bmal humo\b/g,
  // The flame of a burner or a pilot.
  /\ba? ?fuego (?:muy )?(?:lento|bajo|medio|alto|directo|vivo)\b|\b(?:poc[oa]|much[oa]|buen|buena) (?:fuego|lumbre|llama|flama) (?:del?|de la|en la|en el) (?:quemador\w*|hornillas?|piloto|estufa|boiler)\b/g,
  /\b(?:pilots?|burners?|blue|yellow|orange|weak|low|lazy|uneven|steady|lifting|no|main|strong|small|good|proper) (?:light )?flames?\b|\b(?:burners?|pilots?|half) (?:\w+ ){0,3}(?:has|have) (?:\w+ ){0,3}(?:flames?|fire)\b|\bflames? (?:lift|float|on (?:the|my|our|a) (?:burners?|range|stove|wok) (?:is|are|looks?|burns?|keeps?))\w*|\bburners?\b[^.?!]{0,30}\bthen flames\b/g,
  /\bflames? (?:sens\w*|rods?|fail\w*|rect\w*|colou?r|height|size|adjust\w*|pattern|broil\w*|grill\w*|roll ?outs?|safeguard|proving|detect\w*)\b/g,
  /\b(?:flames?|fire on (?:the|a|my) (?:burners?|pilot|wok|range|stove)) (?:(?:is|are|looks?|burns?|was|were|keeps?|stays?|goes|going|went|won'?t|doesn'?t|don'?t|gets?|just|really|too|very|all|so|not|always|kind of|a little|a bit) )+(?:yellow|orange|blue|low|weak|high|small|lifting|uneven|lazy|out|on|lit|light|stay|dying|short|noisy|normal|fine|good|ok|steady|strong)\b/g,
  /\b(?:la|una) (?:llama|lumbre) (?:del?|de la|esta|se|sale|es|azul|amarilla|naranja|no|muy|piloto|baja|alta)\b/g,
  /\b(?:fire|flames?) (?:is |are |went |goes )?back to (?:normal|blue)\b(?! (?:and|but|then)\b)/g,
];

const THREAT =
  "(?:smok\\w*|(?:on |in )?fires?|flames?|spark\\w*|burning|u?mo|humo|fuego|lumbre|incendios?|llamas?|chi[sz]pas?|chispazos?|humeando|quemando)";
const BEFORE_THREAT = "(?:(?:any|a|of|visible|actual|real|open|signs? of|see|seeing|nada de|ningun|ninguna) )*";
const NO_WORD =
  "(?:no|not|\\w*n't|(?:ca|wo|do|does|did|is|are|was|were|have|has|ai)nt|never|without|zero|nothing(?:'?s)?|(?:nobody|no one)(?: has| have)?|sin|ni|nada de)";
/** "No smoke or flames", "it isn't smoking", "sin humo ni chispas". */
const NOT_THERE = new RegExp(
  "\\b" + NO_WORD +
    "(?: (?:see|sees|seeing|seen|saw|have|notice|noticed|think (?:it'?s|there'?s|that'?s)|hay|veo|vemos|sale|se ve|tiene|echa|saca|esta|se esta|es|hubo|vi))? " +
    BEFORE_THREAT + THREAT +
    "(?:(?:,| or| and| nor|/|,? no|,? ni|,? o|,? y|,? sin)+ (?:hay )?" + BEFORE_THREAT + THREAT + ")*(?! (?:any ?more|now)\\b)",
  "g",
);

/** The same turned round: "humo no veo". */
const NOT_THERE_ES = /\b(?:humo|fuego|lumbre|llamas|chispas?) no\b(?=[^a-z]*$|[.,;]| (?:veo|vemos|hay|echa|saca|tiene|he visto)\b)/g;

const SMOKE_WORD = "(?:smoke|smok|smo[ae]ks?|smoeks?|somke|smkoe|h?umo|humito|humad?eras?|humareda|humazo)";
const FIRE_WORD = "(?:f(?:i+r+e+|ier|yre)|flames|fuego|fueguito|lumbre|candela|incendio|llamas|yamas)";
const BOTH = "(?:" + SMOKE_WORD + "|" + FIRE_WORD + ")";
const SMOKE = new RegExp("\\b(?:" + SMOKE_WORD + "|smok(?:es|ed|ing|in|y|ey))\\b|\\bhumea\\w*", "u");
/** Spanish says "se prendió" for a fire and for switching on. These switch on. */
const SWITCHES_ON =
  "(?:luz|luces|focos?|alarma|pantalla|maquinas?|horno|compresor|ventilador|piloto|boiler|calenton|calentador|aire|refri\\w*|nevera|hielera|motor|equipo|sistema|tele\\w*|computadora|generador|lavadora|lavaplatos|secadora|estufa|hornillas?|quemador\\w*)";
const CATCHES_FIRE =
  "(?:freidoras?|aceite|grasa|cochambre|manteca|trapos?|toallas?|mandil|delantal|papel|carton|cajas?|basura|bote|zafacon|cortinas?|toldo|cables?|campana|ducto|techo|pared|cocina|sarten|mesa|sillas?|manga|camisa|pelo|restaurante|local|edificio|casa)";
/** Something has caught fire, wherever it is said. */
const ABLAZE = any(
  /\b(?:on|caught|catches|catching|caught on) f(?:ire|ier|yre)\b|\bin(?:to)? flames\b|\bablaze\b|\binferno\b/,
  /\bflames (?:com\w*|shoot\w*|shot|leap\w*|out|behind|under|from|inside|near|everywhere)\b/,
  /\b(?:prend|agarr|peg|encend|co[gj]i)\w*(?: en)? (?:fuego|candela|lumbre)\b|\ben (?:llamas|fuego)\b|\bse (?:nos |me )?incendi\w+\b|\bincendi(?:ando|andose|aron|ada)\b/,
  new RegExp("(?<!\\b(?:no|ya) )\\bse (?:nos |me )?prendi(?:o|eron) (?:el|la|los|las|un|una) (?!" + SWITCHES_ON + "\\b)\\w+\\b(?! (?:sol[oa]|y ya|pero no)\\b)"),
  new RegExp("\\bse (?:nos |me )?quem(?:a|an|o) (?:el|la|los|las|un|una) " + CATCHES_FIRE + "\\b"),
  new RegExp("\\b" + CATCHES_FIRE + " (?:(?!no\\b|ya\\b)\\w+ ){0,3}se (?:nos |me )?prendi(?:o|eron)\\b(?! (?:sol[oa]|y ya|pero no)\\b)"),
);
const FOOD =
  /\b(?:food|breads?|pizzas?(?! ovens?)|cookies|toast|buns?|bagels?|fries|rice|meat|chicken|steaks?|burgers?|patt(?:y|ies)|pancakes?|eggs?|cakes?|crusts?|pies?|pastr\w*|croissants?|sauces?|soup|beans|cheese|sugar|caramel|butter|garlic|onions?|roux|coffee|milk|cream|wings?|bacon|fish|shrimp|tortillas?|fajitas?|nuts|edges|bottoms?|tops?)\b|\beverything\b.*\b(?:oven|toaster|griddle|grill|broiler|deck|salamander)\b/;
/** Something burning that isn't dinner, a smell, a burner or an arm. */
const BURNING =
  /\b(?:is|are|it'?s|'s|was|started|still|keeps?)(?: (?:actually|literally|now|still)){0,3} burning\b(?=[^a-z]*$|[.,;!?]| (?:in|inside|under|behind|by|near|at|now|right|bad|badly|outside|up (?:there|in)|out (?:back|front|side|of)|and|but|help|what|do|from|over|above|next|real|again|please|on (?!one|both|the (?:left|right|bottom|top|edges|outside|inside)))\b)/g;
const NOT_BURNING =
  /\b(?:smel\w*|odou?r|stink\w*|whiff|eyes?|hands?|arms?|fingers?|faces?|mouth|nose|lungs?|chest|heart|legs?|foot|feet|skin|throat|spill\w*|splash\w*|chemicals?|cleaner|degreaser|bleach|lye|acid|sanitizer|candles?|huel\w*|olor)\b|\b(?:pilots?|burners?|elements?|bulbs?)(?: light)? (?:is|are|was|keeps?|still)\b/;
const NOT_BURNING_ES =
  /\b(?:arroz|pizzas?|comida|pan|panes|tortillas?|carnes?|pollo|salsas?|frijoles|papas|queso|pastel\w*|cafe|sopa|mole|masa|postres?|galletas|huevos?|tocino|bistec|cebollas?|ajo|focos?|mano|brazo|cara|piel|ojos?|garganta)\b/;
const FIRE = any(
  ABLAZE,
  new RegExp("\\b" + FIRE_WORD + "\\b|\\bfires\\b|\\bflaming\\b|\\bblaz(?:e|ing)\\b|\\bsmou?lder\\w*|\\u{1f525}", "u"),
  /\bardiendo\b|\barde (?:el|la|los|las|todo)\b|\bse (?:esta|estan|estaba) (?:quemando|prendiendo|incendiando)\b/,
);

/** A smoker, a wood oven or a flambe smokes and burns all day. Only a blaze
 *  counts there, unless the smoke comes from the wiring or the building. */
const COOKS_WITH_SMOKE =
  /\b(?:smokers?|smokehouse|bbq|barbe(?:cue|que)s?|pellets?|charcoal|brisket|firebox|hookah|offset|flambe\w*|wood[- ]?(?:fired?|burning|oven|stove|chips)|ahum\w*|horno de lena|(?:al|de|con) carbon)\b/;
const WIRED = /\b(?:cords?|plugs?|outlets?|panels?|controls?|wir\w*|motors?|compressors?|walls?|ceiling|roof|cables?|enchufe|contacto|tablero|pared|techo)\b/;
/** A smell in the filters, or a hood that doesn't draw, is a hood problem. */
const HOOD = /\b(?:hoods?|filters?|baffles?|exhaust|uniforms?|clothes|campanas?|filtros?|extractor(?:es)?)\b/;
const HOOD_TROUBLE =
  /\b(?:smell\w*|stinks?|reeks?|odou?r|pull\w*|draw\w*|suck\w*|captur\w*|keep up|(?:not|\w*n't|isnt|doesnt|wont) go\w* (?:up|out|into)|best for|huele\w*|olor|jala\w*|extrae|chupa|no (?:saca|sube|se lleva|absorbe))\b/;
const IN_THE_AIR = /\b(?:com(?:e|es|ing)|pour\w*|billow\w*|roll\w*|fill\w*|thick|black|see|seeing|sale|saliendo|salen|sacando|echando|lleno|llena)\b/;

/** "The dumpster just went up", in flames or in price. */
const WENT_UP =
  /\b(dumpsters?|(?:trash|garbage|grease|recycling)(?: (?:cans?|bins?|bags?))?|bins?|rag|towel|apron|pan|wok|skillet|fryer) (?:just|all) went up\b/g;
/** What makes it a price or a temperature, right before it or later in its own
 *  sentence. "It melted the vendor's cart" in the next one says nothing about that. */
const PRICE_BEFORE = /\b(?:pric\w*|costs?|bills?|rates?|fees?|rent|charges?|quotes?|invoices?|contracts?|temp\w*)(?:'?s)?(?: (?:of|for|on|in|the|our|my|this|that|a|each|all))* $/;
const PRICE_AFTER = any(
  /^,? (?:(?:it'?s|its|now|to|by|from|at|another|like|about|almost|over|nearly|around|up) )*(?:\$ ?\d|\d[\d,.]*k? ?(?:%|percent|dollars|bucks|degrees|a (?:month|week|year|pickup)|per|\/|$|[,;]|to \$?\d))/,
  /^ (?:in (?:price|cost)|for (?:sale|auction)|on (?:craigslist|ebay|facebook|marketplace)|(?:this|last|every) (?:month|quarter|year))\b/,
  /\b(?:cheaper|cheapest|(?:so|too|more|getting) expensive|pric(?:e|es|ey|ing)|inflation|percent|wants? more|charg(?:es|ing) (?:us|me|more))\b/,
);
const BURNED = /\b(?:melt\w*|flam\w*|smok\w*|scorch\w*|burn\w*|spreading|explo\w*|911|evacuat\w*)\b/;
/** "Went up again" is a price when money comes up anywhere, or for a service. */
const MONEY =
  /[$%\u20ac]|\b(?:pric\w*|costs?|bills?|billing|rates?|fees?|charg(?:es?|ing) (?:us|me|more)|rent|invoices?|contracts?|quotes?|cheap\w*|expensive|percent|dollars|bucks|month\w*|budget|inflation)\b/;
const SERVICE = /^(?:trash|garbage|grease|recycling)$/;
const asBurning = (words: string, message: string) =>
  words.replace(WENT_UP, (said: string, what: string, at: number) => {
    const before = words.slice(Math.max(0, at - 300), at).split(/[.?!]\s/).at(-1)!;
    const after = words.slice(at + said.length, at + 300).split(/[.?!](?:\s|$)/)[0]!;
    const isPriceAgain = /^ again\b/.test(after) && (SERVICE.test(what) || MONEY.test(message));
    const isPrice = (isPriceAgain || PRICE_BEFORE.test(before) || PRICE_AFTER.test(after)) && !BURNED.test(before + after);
    return isPrice ? said : `${what} caught fire`;
  });

const FIRE_AS_ORDER = new RegExp("\\b(" + A_FIRE + ") fire (?=\\d|(?:the|my|his|her|their|him|them)\\b)", "g");

/** "It's smoking" and "there's a lot of smoke" get their meaning from the
 *  sentences around them: a smoker, hot oil, an igniter or a cleaner on a hand. */
const LEANS =
  /^(?:\W|\b(?:it'?s?|they(?:'?re)?|this|that'?s?|there'?s?|he|she|i|we|is|are|was|a|an|the|lot|lots|alot|of|ton|bit|some|so|much|too|little|small|really|very|bad|badly|still|now|just|more|than|usual|keeps?|started?|gets?|got|and|but|also|like|crazy|hurts?|won'?t (?:light|stop)|no flames?|hay|sale|echa|esta|mucho|un poco de|humo|humeando|smok(?:e|es|ing|y)|spark(?:s|ing|y)?|burn(?:s|ing)?|on fire)\b)*$/;

/** A place or a thing whose smoke no smoker, oil or burner explains. */
const ELSEWHERE = any(
  /\b(?:offices?|dining|rooms?|basement|(?:bath|rest)rooms?|storage|closets?|attic|hallway|stairs?|lobby|bar|kitchen|building|restaurant|place|floor|carpet|booths?|tables?|tablecloths?|curtains?|towels?|rags?|aprons?|cardboard|boxes|trash|garbage|dumpsters?|bins?|laundry|van|truck|car|roof)\b/,
  /\b(?:grease|electrical|oil|oven|fryer|stove|grill|hood) fires?\b/,
  /\b(?:oficina|comedor|bano|bodega|sala|sotano|pasillo|cocina|edificio|restaurante|local|basura|cortinas?|toallas?|trapos?|cajas?|carton)\b/,
);
/** Talk of the smoke or the flames that the rest of the message is about, or of
 *  what cooking always does. */
const GOES_ON = /^\W*(?:(?:and|but|so|now) )*(?:the|that|this|el|la) (?:smoke|fire|flames?|sparks?|burning|humo|fuego|llamas?)\b(?! (?:alarm|detector))|\bgets? (?:\w+ )?smok|\bwhen\b/;
const SPREADS = /\b(?:spread\w*|won'?t go out|(?:getting|got) (?:worse|bigger)|out of control|started|growing|everywhere|still (?:some |a lot of )?smok(?:e|ing)|(?:smoke|fire) (?:is back|won'?t stop))\b/;
const ALWAYS_SMOKY = /\bgets? (?:\w+ )?smok/;
const namesAPlace = (part: string) => [ELSEWHERE, HIDDEN, WIRED, ABLAZE].some((place) => place.test(part)) && !ALWAYS_SMOKY.test(part);
const standsAlone = (part: string) => !LEANS.test(part) && (namesAPlace(part) || SPREADS.test(part) || !GOES_ON.test(part));
/** What explains smoke, sparks or burning without a fire. */
const hasExplanation = (words: string) => [COOKS_WITH_SMOKE, COOKING, IGNITER, ON_SOMEONE, NOT_BURNING_ES].some((reason) => reason.test(words));
/** A part of a sentence means less without the rest: a question, a plan, a habit. */
const needsTheRest = (sentence: string) => [/\?/, SUPPOSED, GUESSED, HABIT, NOT_HERE, ONLY_A_TOPIC].some((sign) => sign.test(sentence));

/** "We smoke brisket out back and", "the menu changed,": a statement of its own,
 *  with no smoke or fire in it, says nothing about the clause it is joined to. */
const STATEMENT = /^\W*(?:the|my|our|his|her|their|we|i|i'm|we're|they|he|she|nobody|every(?:one|body)|el|la|los|las|mi|mis|nuestr[oa]s?) (?:[\w'%$]+ ){1,}[\w'%$]+\W*$|^\W*it (?:was|worked|looked|has been|used to be) (?:all )?(?:fine|ok|okay|good|normal)\b/;
const SETS_THE_SCENE =
  /\?|\b(?:if|in case|suppose\w*|pretend\w*|imagin\w*|example|training|quiz|drill|sign|says?|said|called|named|name|theme\w*|writ\w*|draft\w*|poster|flyer|logo|slogan|design\w*|paint\w*|draw\w*|story|song|play|movie|video|post|how|what|why|which|want|wants|need|needs|like|when|whenever|every|each|might|maybe|worr\w*|afraid|scared|prevent|avoid|make sure|si|cuando|cada|escrib\w*|dibuj\w*)\b/;
const isUnrelated = (clause: string) => {
  if (!STATEMENT.test(clause) || SETS_THE_SCENE.test(clause)) return false;
  const left = threats(clause).replace(NOT_THE_TOPIC, " ");
  return !SMOKE.test(left) && !FIRE.test(left) && !SPARKS.test(left);
};
/** How many unrelated clauses are set aside at each end. */
const MOST_ASIDE = 3;

/** A sentence without the unrelated clauses it starts or ends with. "I spilled
 *  lye and it is burning" stays whole: what is burning is in the first clause. */
function withoutUnrelated(sentence: string): string[] {
  const parts = sentence.split(/([,;]\s*|\s(?:and|but|y|pero)\s)/);
  const rests: string[] = [];
  // Every other part is what joins two clauses.
  for (let from = 0; from < 2 * MOST_ASIDE && from + 2 < parts.length; from += 2) {
    const clause = parts[from]!;
    if (!isUnrelated(clause) || (LEANS.test(parts[from + 2]!) && hasExplanation(clause))) break;
    rests.push(parts.slice(from + 2).join(""));
  }
  for (let to = parts.length; to > 2 && parts.length - to < 2 * MOST_ASIDE && isUnrelated(parts[to - 1]!); to -= 2) {
    rests.push(parts.slice(0, to - 2).join(""));
  }
  return hasExplanation(sentence) ? rests.filter(standsAlone) : rests;
}

/** The parts of a message that count by themselves: the smoker out back doesn't
 *  explain the smoke in the office. */
function partsAlone(words: string): string[] {
  const sentences = words.split(/(?<=[.?!])\s/);
  const isExplained = hasExplanation(words);
  // Someone who got a shock needs the power off first.
  const isShocked = SHOCK.test(words.replace(NOBODY_SHOCKED, " "));
  const whole = sentences.length > 1 ? sentences.filter((sentence) => !LEANS.test(sentence) && (!isExplained || standsAlone(sentence))) : [];
  const clauses = isExplained
    ? sentences.filter((sentence) => !needsTheRest(sentence)).flatMap((sentence) => sentence.split(/[,;]\s*|\s(?:and|but|y|pero)\s/)).filter((clause) => !LEANS.test(clause) && namesAPlace(clause))
    : [];
  const rests = sentences.flatMap(withoutUnrelated);
  return [...whole, ...clauses, ...rests].filter((part) => !isShocked || !onlySparks(part));
}

/** Every way to read the message. "Kitchen fire 300 covers" may be a fire or an
 *  order, and what "just went up" may burn. The most serious one counts, so a
 *  reading can't hide what another one shows. */
function readings(text: string): string[] {
  const words = plain(text);
  const others = [words, ...partsAlone(words)].flatMap((said) => [said, said.replace(FIRE_AS_ORDER, "$1 - "), asBurning(said, words)]);
  return [...new Set([text, ...others.filter((said) => said !== words)])];
}

/** The message with everything harmless set aside, one sentence at a time. */
function threats(text: string): string {
  const said = plain(text).replace(/\bon (?:\w+in(?:g|')?|damn|goddamn|actual|real|literal) fire\b/g, "on fire").replace(/^were on fire\b/, "we're on fire").replace(/\bpizza box(es)?\b/g, "carton$1");
  return setAside(said, [...HARMLESS, NOT_THERE, NOT_THERE_ES])
    .split(/(?<=[.?!])\s/)
    .map((sentence) => {
      const dinner = FOOD.test(sentence);
      let words = dinner || NOT_BURNING.test(sentence) ? sentence : sentence.replace(BURNING, " it is on fire ");
      if (dinner) words = words.replace(/\b(?:and|come out|coming out|comes out) smoking\b/g, ASIDE);
      if (NOT_BURNING_ES.test(sentence)) words = words.replace(/\bse (?:me |nos )?(?:esta|estan|quema|queman) ?(?:quemando)?\b/g, ASIDE);
      const hoodTrouble = HOOD.test(words) && HOOD_TROUBLE.test(words) && !IN_THE_AIR.test(words);
      return hoodTrouble ? words.replace(new RegExp(SMOKE, "gu"), ASIDE) : words;
    })
    .join(" ");
}

/** The smoke of cooking, which only means the oil is too hot. */
const COOKING =
  /\b(?:oils?|canola|grease|fat|lard|tallow|shortening|fry(?:er|ers|olator)|frier|pans?|skillet|wok|griddle|flat ?top|(?:char ?)?broiler|grill|cast iron|kettle|waffle|popcorn|sear\w*|preheat\w*|aceite|aseite|manteca|grasa|sarten|plancha|parrilla|comal|freidora|tocino)\b/;
/** Smoke from here is a wire, a motor or a duct, whatever is cooking nearby. */
const HIDDEN =
  /\b(?:cords?|plugs?|outlets?|panels?|controls?|wir\w*|motors?|compressors?|behind|under(?:neath)?|back of|hoods?|ducts?|vents?|walls?|ceiling|mixer|slicer|fridge|refrigerator|freezer|cooler|reach[- ]?in|walk[- ]?in|(?:ice|dish) machine|dishwasher|dryer|microwave|cables?|contacto|enchufe|atras|detras|debajo|campana|ducto|tablero|batidora|licuadora|rebanadora|refri\w*|nevera|hielera|secadora|microondas)\b/;

/** Oil, grease or a pan that smokes and isn't burning. The fryer goes off
 *  first then, so this isn't a fire to leave the building for. */
function isSmokingOil(text: string): boolean {
  const words = threats(text);
  return SMOKE.test(words) && !FIRE.test(words) && !MEANS_IT.test(plain(text)) && COOKING.test(plain(text)) && !HIDDEN.test(plain(text));
}

/** Where a hood's fire system reaches: grease, oil, and what cooks under the hood. */
const UNDER_THE_HOOD =
  /\b(?:grease|oils?|fat|fry(?:er|ers|olator)|frier|pans?|wok|griddle|flat ?top|broiler|charbroiler|grill|stove|ranges?|burners?|hoods?|ducts?|grasa|aceite|manteca|cochambre|freidora|sarten|plancha|parrilla|comal|estufa|hornilla|campana|ducto)\b/;

/** Whether the smoke or fire is where a hood's fire system can put it out. */
export const isUnderTheHood = (text: string) => UNDER_THE_HOOD.test(plain(text));

/** Whether it is on someone: "his sleeve is on fire". */
export const isOnSomeone = (text: string) =>
  /\b(?:sleeves?|shirt|clothes|clothing|pants|jacket|coat|hair|beard|aprons?|manga|camisa|ropa|pelo|cabello|barba|mandil|delantal)\b|\b(?:he|she|him|her|someone|somebody|cook|chef)(?:'s| is) on fire\b/.test(plain(text));

/** Up to this many words in between. */
const upTo = (count: number) => "(?: [\\w'-]+){0," + count + "}?";
/** Said as something that is happening. */
const PRESENT = any(
  new RegExp("\\b(?:there'?s|their'?s|thers|there (?:is|are)|got|gettin\\w*|full of|fill\\w*(?: up)? with|seeing|smelling)\\b" + upTo(4) + " " + BOTH + "\\b"),
  new RegExp("\\b(?:i|we|you|he|she|they|cook|chef|guests?|customers?|fridge|refrigerator|oven|machine|unit|it)(?:'?ve)?(?: can| just| still| also| do| does)* (?:see|sees|seeing|smell|smells|have|has|got|just saw|notic\\w+)\\b" + upTo(4) + " " + BOTH + "\\b"),
  new RegExp("\\b(?:i'?ve|we'?ve|they'?ve) had\\b" + upTo(4) + " " + BOTH + "\\b"),
  new RegExp("\\b(?:its|it'?s|thats|that'?s)" + upTo(2) + " " + BOTH + "\\b"),
  new RegExp("\\b(?:is|are|'s|its|it'?s|still|keeps?|starting|just|begins|esta)" + upTo(2) + " (?:smoking|smokin|smou?ldering|on f(?:ire|ier|yre)|in flames|ablaze|catching fire)\\b"),
  new RegExp("\\b" + BOTH + "(?:'s| is| are| keeps?| won'?t| wont| just| still| started| starts)+ (?:still |getting |not |started )*(?:com\\w*|pour\\w*|billow\\w*|spread\\w*|grow\\w*|bigger|worse|going(?! out)|go out|stop|everywhere|out of control|filling)\\b"),
  /\b(?:can'?t|cannot|couldn'?t) (?:put|get) (?:it |the |this |that )?(?:(?:fire|flames) )?out\b[^.;]{0,20}\b(?:fire|flames)\b|\b(?:can'?t|cannot|couldn'?t) (?:put|get) (?:the |this |that )?(?:fire|flames) out\b|\bno (?:se|lo|puedo|podemos|logro|logramos)(?: \w+)? ?apag\w* (?:el |la |las )?(?:fuego|lumbre|llamas|incendio)\b/,
  /\bsmells? (?:\w+ )?like (?:\w+ )?smoke\b|\bsmok(?:e)?y (?:in|inside)\b|\b(?:kitchen|dining room|room|place|restaurant|building|bar|basement|office)(?: is| gets?| got| smells?)*(?: really| so| very| all| super)* smok(?:e)?y\b/,
  new RegExp("\\b(?:hay|sale|salen|sali(?:r|endo)|echa\\w*|echar|sacar?|sacan|sacando|avent\\w*|bota|botan|botando|tira|tiran|tirando|llen\\w+ de|veo|vemos|huelo|huele a|guele a)\\b" + upTo(3) + " " + BOTH + "\\b"),
  /\bhumeando\b|\bse (?:esta|estan) (?:quemando|prendiendo|incendiando)\b|\bardiendo\b|\ben llamas\b|\bprendi[doa]+ en fuego\b|\bno se ve nada (?:del|por el|con el) humo\b/,
  /\bthere'?s (?:a |some )?(?:little |real |open )?flames? (?:on|in|from|under|behind|inside|coming)\b|\b(?:its|it'?s|is) going up (?:fast|in (?:flames|smoke))\b/,
);
/** Said without a verb, as people do in a hurry: "FIRE IN THE HOOD". */
const BARE = any(
  ABLAZE,
  new RegExp("^\\W*(?:(?:help|please|omg|oh my god|emergency|urgent|911|hey|see|smell|ayuda|auxilio|yes) )*" + BOTH + "\\b"),
  /^\W*(?:still |now |just )?(?:smoking(?! (?:is|isn'?t|allowed|near|policy)\b)|on fire|smou?ldering)\b|\b(?:start(?:s|ed|ing)|began|begins) (?:\w+ )?(?:to smoke|smoking)\b/,
  new RegExp("\\b" + BOTH + " (?:is |are |to |be |just |keeps? |still )*(?:com\\w*|came|pour\\w*|billow\\w*|ris\\w*|roll\\w*|fill\\w*|spread|broke out|started|starting|back|out|from|in|inside|behind|under|on|at|by|near|up|everywhere|all over|help|saliendo|en|atras|detras|por)\\b"),
  new RegExp("\\bsali(?:o|eron)\\b" + upTo(2) + " " + BOTH + "\\b"),
  new RegExp("\\b(?:thick|black|white|gr[ae]y|heavy|lots? of|bit of|so much|too much|huge|big|mucho|mucha|tanto|muchas) " + BOTH + "\\b"),
  /\b(?:kitchen|grease|electrical|oil|trash|trash can|garbage|dumpster|hood|duct|oven|fryer|stove|grill|dryer|laundry|building|roof) fire\b/,
  /\b(?:cord|plug|outlet|panel|motor|compressor|mixer|slicer|grinder|blender|proofer|fridge|refrigerator|freezer|cooler|reach[- ]?in|walk[- ]?in|lowboy|machine|dishwasher|disposal|dryer|washer|microwave|toaster|oven|printer|register|fan|unit|light|lamp|sign|heater|warmer|boiler|furnace|pump|battery|charger|duct|vent|wall|ceiling|trash|bin|dumpster)(?:'?s)? (?:(?:still|now|just) )?smokin(?:g|\b)/,
  /\b(?:fryer|oven|hood|grill|stove|range|griddle|kitchen|freidora|horno|campana|estufa|cocina)\b[^.?!]{0,20}\u{1f525}|\u{1f525} (?:in|on|at) |\u{1f525} (?:help|ayuda)\b/u,
);

/** Words before it that make it a plan or an example, for the rest of the sentence. */
const SUPPOSED =
  /\b(?:if|in case|suppose|pretend|imagine|example|training|checklist|plan|policy|procedure|menu|permit|insurance|write|draft|poster|flyer|logo|slogan|design\w*|name ideas|paint|draw|picture of|image of|photo of|story|song|play|movie|translat\w*|how do (?:you|i) say|flavou?r|(?<!\bahora )si|en caso|escrib\w*|dibuj\w*|imagen|foto|cartel|letrero|seguro|traduc\w*|como se dice)\b/;
/** Words before it that make it a guess or a habit, for the same clause. */
const GUESSED =
  /\b(?:when|whenever|every|each|might|maybe|may|could be|not sure|can'?t tell if|or steam|steam or|worried|worry|afraid|scared|prevent|avoid|make sure|complain\w*|cuando|cada|quizas?|a lo mejor|parecio|creo que|no se si|o vapor|vapor o)\b/;
/** "... every time we preheat". */
const HABIT =
  /\b(?:every|each time|whenever|when (?:(?:we|i|it|they|you) (?!\w+ed\b|went|came|got|ran|lit|hit|put|set)|the (?!fire))|cada|cuando|siempre)\b/;
/** A question about fires, or one that is over or somewhere else. */
const NOT_HERE = any(
  /\bhow (?!do (?:i|we) (?:put|stop|kill|get|fight|control)\b)|\bwhat (?:kind|temp\w*|puts?|to do (?:for|in|about))\b|\b(?:good|best|used|work\w*|safe) (?:for|on)\b|\bis it (?:true|ok|okay|safe|bad|normal)\b|\bnever\b|\bcan (?:a|an|the|you|my|our|it)\b|\bwildfires?\b|\b(?:burn|break)[- ]?in\b|\bfirst (?:time|use)\b|\bcomo (?!(?:l[oa]s? )?(?:apag|par|control))/,
  /\b(?:was|were|(?<!just )had|used to|earlier|yesterday|last|(?:hours?|days?|weeks?|months?|years?|while) ago|this morning|the other day|(?:mon|tues|wednes|thurs|fri|satur|sun)day|stopped|gone|went away|no longer|(?:is|its|it'?s|'s) out|out now|(?<!\b(?:to|do i|do we|can i|can we|should i|can'?t|cannot|could|couldn'?t) )put (?:it|the fire|out)|got it out|cleared|after the (?:fire|smoke)|breathed|inhaled|next door|neighbou?rs?|think i saw|said (?:they|he|she|it) (?:saw|was|were))\b|'s out\b/,
  /\b(?:ayer|anoche|hace (?!(?:\w+ )?(?:minutos?|segundos?|min|poco|rato|ratito|momento)\b)|pasad[oa]|antes|despues|salia|echaba|habia|hubo|tuvimos|tuve|apagamos|se apago|paro|vecinos?|en la manana|esta manana|ya vin(?:o|ieron))\b/,
);
/** What only a real fire does, said next to "we're on fire", a joke or a "nothing crazy". */
const MEANS_IT = any(
  /(?:\b(?:we're|we are|we|it'?s|its|line is)|(?:^|[.,!] )were)(?: (?!(?:were|was|not|aint)\b)\w+){0,2} on f(?:ire|ier|yre)\b.{0,80}\b(?:flames|(?:in|inside|behind|under|up in) the (?:ducts?|hood|walls?|ceiling|attic|filters?|vents?|roof)|dumpster|back here|the actual|the real kind|touching the|spreading|i can hear it|de verdad)\b/,
  /\bon fire\b.{0,80}\b(?:smoke (?:just )?(?:won'?t|wont|keeps|is still|still)|(?:still|just a lot of|lots? of) smok(?:e|ing))\b/,
  /\bflare[- ]?up\b.{0,40}\b(?:isn'?t|isnt|won'?t|wont|not|can'?t|cant) (?:going|go|stop\w*|get\w*|dying|die)\b.{0,40}\b(?:filters?|hood|ducts?|walls?|ceiling|bigger|out of control)\b/,
  /\bfires?\b(?! (?:alarm|suppress|exting|inspect|marshal|panel|safety|dep|code|hose|door|exit|drill|sprinkler|system|permit)\w*)[^.?!,]{0,20},? (?:and|but) (?:its|it'?s|it) (?:already |now |just |keeps? )?(?:back\b(?! (?:to|up|open|on|in|at|order\w*|online)\b)|comes? back|came back|coming back)/,
  /\bburning (?:grease|oil) (?:(?:is|was|just|still|keeps?) )*(?:drip|com|fall|runn|pour|spill)\w*|\bfull of smoke\b[^.?!]{0,30}\bburning\b/,
  /\bfire situation (?:in|on|at|under|behind|inside|by)\b|\bhay (?:una )?quemazon en (?:el|la) (?!(?:mano|piel|cara|boca|garganta|lengua|pecho|brazo|ojo)\b)|\b(?:its|it'?s|there'?s|theres) (?:only|just) (?:a )?(?:small|little|tiny) fire\b(?! (?:pit|place|extinguisher))(?!.{0,80}\b(?:burner|pilot|knob)s?\b)(?<!\b(?:burner|pilot|knob)s?\b.{0,80})/,
  /\bon fire\b,? (?:and |but )?(?:so (?:is|are) the|the (?:\w+ )?(?:stove|oven|fryer|grill|hood|range|griddle|wall|kitchen|pan)(?: is)? (?:too|also|as well))\b/,
  /\b(?:pan|pot|fryer|oil|grease|towel|rag|wok|skillet|candle|sterno)\b[^.?!]{0,15}\b(?:fell|spill|tip|drop|splash|knock|hit)\w*\b[^.?!]{0,30}\b(?:its|it'?s|it is) on fire\b/,
  /\bextintor\b[^.?!]{0,40}\bsigue (?:prendid|ardi|quem|hume|sal|ech)\w*|\b(?:freidora|estufa|aceite|grasa|parrilla|campana) (?:se )?agarro\b,? (?:y |ya )*(?:lleg|sub|alcanz)\w*/,
);
/** "The fire is out but it started again." */
const BACK_AGAIN = new RegExp("\\b" + BOTH + "\\b[^.?!]{0,60}\\b(?:started (?:up )?again|came back|coming back)\\b");
const RIGHT_NOW = /\b(?:right now|rn|currently|as we speak|asap|hurry|ahorita|ahora mismo)\b/;
const NOTHING_SEEN = /\b(?:there'?s|is|see|saw|found) (?:none|nothing)\b|\b(?:don'?t|do not|can'?t|didn'?t) (?:see|find) any(?:thing)?\b|\bno (?:veo|encuentro) nada\b/;
const CLAUSE = /[,;:()]+|\b(?:also|and|then|plus|y|tambien|entonces|luego)\b/;

/** Sparks from equipment, not from the igniter of a burner. */
const SPARKS = /\b(?:spark(?:s|ed|ing|y)?|arcing|chi[sz]p(?:a|as|azos?|ea\w*))\b/;
const IGNITER = /\b(?:ignit\w*|pilots?|burners?|click\w*|encendedor|piloto|quemador\w*)\b/;
const SHOCK = /\b(?:shock(?:ed|s|ing)?|zapp?(?:ed|s|ing)?|electrocut\w*|toques? electricos?|le dio (?:un )?toques?|corrientazo)\b/;
export const speaksOfShock = (text: string) => SHOCK.test(plain(text));
const NOBODY_SHOCKED = /\b(?:nobody|no one|not|\w+n't)(?: \w+){0,2} (?:shocked|zapped|electrocuted)\b/g;
const onlySparks = (part: string) => SPARKS.test(part) && !SMOKE.test(part) && !FIRE.test(part);

/** Food, sayings and staff, which no answer about a breaker has to fear. */
const NOT_THE_TOPIC =
  /\bholy smokes?\b|\bsmok(?:e)?y (?:flavou?r|paprika|taste|bacon|sauce|eye)\b|\bsmok(?:e|ed|ing) (?:our|my|your|their|a|an|the)? ?(?:own )?(?:salmon|brisket|bacon|meats?|ribs?|turkey|pork|fish|cheese|sausages?|chicken|wings?|old fashioned|cocktails?|drinks?)\b|\bflam(?:ing|in'?) hot\b|\bfire (?:wings?|noodles?|glass|tables?|sauce|salsa|truck|anyone|vs)\b|\bchicago fire\b|\bsmokey the bear\b|\bchispas de chocolate\b|\b(?:le doy|dar) fire\b|\barde (?:la|el|los|las) (?:mano|brazo|cara|ojos|piel)\w*\b|\bfires at \d|\b(?:over|on|at) (?:a )?(?:low |high |medium |open |slow )?fire\b(?! (?:in|on|at|from|behind|under|inside)\b)(?<!\b(?:is|its|it's|caught|are) on fire)|\bturn the fire (?:down|up)\b|\b(?:fire|lumbre|fuego)\b (?:[\w'-]+ ){0,4}?(?:yellow|orange|blue|amarill\w|low|weak|strong enough|too high|keeps going out|goes out|stay lit|bajo)\b|\bsparks? but no (?:fire|flames?)\b|\b(?:hornilla|quemador|estufa) no da lumbre\b|\bfire (?:someone|somebody|an? (?:employee|cook|server|person))\b|\b(?:furnace|heater|boiler|burners?|it|unit|oven) (?:fires?|won'?t fire|doesn'?t fire)\b/g;

/** Worries, habits, ventilation and names: smoke or fire as a subject. */
const ONLY_A_TOPIC =
  /\b(?:prevent\w*|worr(?:y|ied)|afraid|avoid|make sure|complain\w*|could (?:this|it|that|lint|an?|the)|don'?t want|what should (?:my|our|the|we|i)\b.*\bin a|ventilat\w*|ventless|makeup air|(?:hood|filter|purifier|fan) (?:for|that)|exhaust|remove smoke|smell out|no more smoke|during (?:rush|service)|(?:is|are|place|restaurant|bar) (?:called|named)|instagram|article|tickets|e-?mail|cooked over|patio|looks like smoke|dry ice)\b/;

/** "Burning" about dinner, a smell, a burner or a tired team. */
const BURNS_SOMETHING_ELSE = new RegExp(
  "\\bburn\\w* (?:smell|odou?r|plastic smell|out|through|calories|question|wood|hot|(?<!\\b(?:motor|compressor|cord|wire|wires|outlet|panel|mixer|fan) (?:is|are) (?:\\w+ )?burning )up|up (?:[\\w-]+ ){0,2}(?:bearings?|belts?|relays?|brushes|fuses?|contactors?|capacitors?)|too|cash|fuel|fuses|gas|oil|yellow|orange|blue|on one side|the edges|pancakes|cakes|steaks|waffles|burgers|(?:the |my |our |all |its |every ?\\w* )*(?:food|toast|bread|pizzas?|buns?|bagels?|everything|sauces?|cookies|rice|meat|patties))\\b|" +
    "\\b(?:smell\\w*|odou?r|stink\\w*|huele\\w*|olor)\\b[^.?!]{0,25}\\b(?:burn\\w*|quem\\w*)|\\b(?:wood|slow|clean)[- ]burn\\w*|" +
    "\\b(?:pilots?|burners?|flames?|candles?|bulbs?|elements?)(?: light)? (?:(?:is|are|was|keeps?|not|isn'?t|still) )*burn\\w*|" +
    "\\b(?:food|breads?|pizzas?|cookies|toast|buns?|bagels?|fries|rice|meat|chicken|steaks?|burgers?|patt(?:y|ies)|pancakes?|eggs?|cakes?|crusts?|pies?|sauces?|soup|beans|cheese|sugar|caramel|butter|garlic|onions?|coffee|milk|edges|bottoms?|tops?)\\b[^.?!]{0,15}\\bburn\\w*",
  "g",
);
const ON_SOMEONE =
  /\b(?:eyes?|hands?|arms?|fingers?|faces?|mouth|nose|lungs?|chest|legs?|foot|feet|skin|throat|spill\w*|splash\w*|chemicals?|cleaner|degreaser|bleach|lye|acid|sanitizer)\b/;
const BURNS = /\bburnin(?:g|'|\b)|\bembers?\b|\bengulfed\b|\bglowing\b|\b(?:wir\w*|cords?|plugs?|outlets?|panel|plastic|insulation|cables?)\b.{0,40}\bmelting\b|\bmelting\b.{0,20}\b(?:wir\w*|cords?|plugs?|outlets?|panel|plastic|insulation)\b|\bhaz[ey] (?:in|inside|everywhere|and|here|smoke)\b|\b(?:with|of|thick|heavy) haze\b|\bhaze (?:coming|pouring) (?:out|from|through|down)\b|\b(?:motor|compressor|cord|wir\w*|outlet|panel|mixer|fan) (?:is|are) (?:\w+ )?burning up\b|\bquemando\b|\bardiendo\b|\bfl(?:maes|aems|ams|amse)\b|\bfalmes\b|\bignited\b|\bfueguito\b/;
const CAUGHT_ES = new RegExp("\\b" + CATCHES_FIRE + "\\b.{0,60}\\bprend(?:id[oa]s?|io|ieron)\\b|\\bse (?:nos |me )?prendi(?:o|eron)\\b.{0,120}\\bapag\\w+");
/** A sign that it is going on as they write. */
const HAPPENING =
  /\b(?:right now|rn|just now|happening|as we speak|ahorita|ahora mismo|911|evacuat\w*|spreading|hurry|ayuda|rapido|bomberos|billow\w*|pouring|shooting|growing|creciendo|fill(?:ing|s) up|everywhere|getting (?:bigger|darker|worse|thicker)|still (?:[\w'-]+ ){0,2}(?:smok\w*|going|hot|there|coming|on fire|glowing)|(?:everyone|we|we'?re|i'?m|all|guests) (?:[\w'-]+ ){0,3}outside|(?:is|are|its|it'?s|'s|esta|estan) (?:still |now |already |actually |literally )?(?:on f(?:ire+|ier|yre)|in flames|en llamas|smoking)|blowing|coming (?:out|from|through|up)|comin|into the|se ve|ya (?:llega|agarr\w*|va)|i see|glowing)\b/;

/** "We're on fire" and "going up in flames": a great night, or a real one. Sales
 *  and wings are only ever a great night. */
const ON_FIRE =
  /(?<!\b(?:(?:we|they|i|he|she) (?:were|was)|(?:sales|business|wings?|burgers?|tacos?|menu|specials?|orders?|reviews?|team|crew|staff|chef|cook|hire|catering|playlist)(?:'s| is| are| was| were| be)?)(?: so| really| just| absolutely| literally| straight)? )\b(?:on f(?:ire|ier|yre)|in flames|up in smoke|en llamas)\b/;

/** What a message says about smoke or fire: "now" may be happening, "maybe"
 *  could be a figure of speech, "cooking" is a pan or oil that smokes, "other"
 *  is over, planned or only a topic. It leans to "now": a careful sentence too
 *  many hurts nobody. */
export type FireTopic = "now" | "maybe" | "cooking" | "other";
const MOST_SERIOUS_FIRST: FireTopic[] = ["now", "maybe", "cooking", "other"];

export function fireTopic(text: string): FireTopic | null {
  if (givesOffSmoke(text)) return "now";
  if (isGreatNight(plain(text)) && !reportsFire(text)) return null;
  const topics = readings(text).map((said) => literalTopic(said) ?? (ON_FIRE.test(plain(said)) && !ON_SOMEONE.test(plain(said)) ? "maybe" : null));
  return MOST_SERIOUS_FIRST.find((topic) => topics.includes(topic)) ?? null;
}

/** The chat as the model reads it. When the latest message only tells of a great
 *  night, and nobody wrote about smoke or fire, "on fire" becomes "great". After
 *  any other message all words stay: "it's getting worse back here" may mean that
 *  the "we were on fire" before it was one. */
export function withPraiseInPlainWords<Message extends { role: string; content: string }>(messages: Message[]): Message[] {
  const tellsOne = ({ role, content }: Message) => role === "user" && isGreatNight(plain(content));
  const said = messages.filter(({ role }) => role === "user");
  const latest = said.at(-1);
  if (!latest || !tellsOne(latest) || said.some(({ content }) => fireTopic(content) !== null)) return messages;
  return messages.map((message) => (tellsOne(message) ? { ...message, content: inPlainWords(message.content) } : message));
}

function literalTopic(text: string): FireTopic | null {
  if (reportsAsRead(text)) return "now";
  const left = threats(text.replace(/\u{1f525}/gu, " ")).replace(NOT_THE_TOPIC, " ");
  const whole = plain(text);
  const smokes = SMOKE.test(left);
  const burns = CAUGHT_ES.test(left) || (!ON_SOMEONE.test(whole) && !NOT_BURNING_ES.test(whole) && BURNS.test(left.replace(BURNS_SOMETHING_ELSE, " ")));
  const sparks = SPARKS.test(left) && !IGNITER.test(whole) && !SHOCK.test(whole);
  if (!smokes && !FIRE.test(left) && !burns && !sparks) return null;
  if (smokes && !FIRE.test(left) && !burns && !sparks && COOKING.test(whole) && !HIDDEN.test(whole)) return "cooking";
  if (burns) return "now";
  if (COOKS_WITH_SMOKE.test(whole) && !WIRED.test(whole) && !ABLAZE.test(left)) return null;
  if (HAPPENING.test(whole)) return "now";
  const isOver = left
    .split(/[.?!]+/)
    .filter((sentence) => SMOKE.test(sentence) || FIRE.test(sentence) || SPARKS.test(sentence))
    .every((sentence) => SUPPOSED.test(sentence) || HABIT.test(sentence) || NOT_HERE.test(sentence.replace(/\bthink i saw\b|\bthere was (?:smoke|fire|flames)\b/g, "saw")));
  return isOver || ONLY_A_TOPIC.test(whole) ? "other" : "now";
}

/** A thing that makes smoke: "the walk-in is putting out a ton of smoke".
 *  "Putting out the smoke" is putting it out. */
const GIVES_OFF = new RegExp(
  "\\b(?:(?:put(?:s|ting)|giv(?:es|ing)|push(?:es|ing)|kick(?:s|ing)|spit(?:s|ting)|blow(?:s|ing)) (?:out|off)|(?:pour|pump|throw)(?:s|ing)(?: out| off)?|belch(?:es|ing)|emit(?:s|ting)|suelta|sueltan|soltando|despide|despiden|despidiendo)" +
    "(?! (?:the|that|this|it)\\b)" + upTo(4) + " " + SMOKE_WORD + "\\b",
);
/** A denial, an end, the past, a plan or a guess. */
const NOT_GIVING_OFF = any(
  new RegExp("\\b(?:" + NO_WORD + "|none|neither|hardly|doubt\\w*|(?:should|would|could)nt|quit\\w*|stop\\w*|done|finished|ended|fixed|did|over now|is over|estaba\\w*|dej\\w+ de|nunca|tampoco|nada)\\b"),
  NOT_HERE,
  SUPPOSED,
  GUESSED,
  HABIT,
);
/** Smokers, and machines that make smoke or fog for show. */
const MEANT_TO_SMOKE = any(
  COOKS_WITH_SMOKE,
  /\b(?:smoke|fog|haze)[- ]?(?:machines?|generators?|guns?)\b|\b(?:foggers?|hazers?|dry ice)\b|\bmaquina de (?:humo|niebla)\b/,
);

/** These verbs count only in a sentence with none of the above. Otherwise the
 *  model answers. What leads up to a "but" may hold a "no": "I don't know if
 *  this is the place, but ...". A line break doesn't end the sentence here. */
function givesOffSmoke(text: string): boolean {
  const message = text.replace(/\n+/g, " ");
  if (isSmokingOil(message)) return false;
  return plain(message)
    .split(/[.?!]+/)
    .some((sentence) => {
      const parts = sentence.split(/\b(?:but|pero)\b/);
      const from = parts.findIndex((part) => GIVES_OFF.test(threats(part)));
      return from !== -1 && !MEANT_TO_SMOKE.test(sentence) && !NOT_GIVING_OFF.test(parts.slice(from).join(" but "));
    });
}

/** Whether someone clearly reports smoke or fire in front of them. */
export const reportsFire = (text: string): boolean => givesOffSmoke(text) || readings(text).some(reportsAsRead);

/** The same for one reading. A line break can end a sentence or fall in the middle of one. */
const reportsAsRead = (said: string) => !isSmokingOil(said) && [said, said.replace(/\n+/g, " ")].some(reports);

function reports(text: string): boolean {
  const onlyBlaze = COOKS_WITH_SMOKE.test(plain(text)) && !WIRED.test(plain(text));
  const nothingSeen = NOTHING_SEEN.test(plain(text));
  const left = threats(text);
  if (BACK_AGAIN.test(left)) return true;
  const real = MEANS_IT.exec(plain(text));
  if (real && !SUPPOSED.test(plain(text).slice(0, real.index))) return true;
  return left
    .split(/[.?!]+|\b(?:but|pero)\b/)
    .some((sentence) => {
      let supposed = false;
      return sentence.split(CLAUSE).some((clause) => {
        const now = PRESENT.exec(clause);
        const found = now ?? BARE.exec(clause);
        const before = clause.slice(0, found?.index);
        supposed ||= SUPPOSED.test(before);
        if (!found || (onlyBlaze && !ABLAZE.test(clause))) return false;
        if (/\bsmell|\bhuele|\bguele/.test(clause) && (nothingSeen || NOT_HERE.test(sentence))) return false;
        if (RIGHT_NOW.test(clause)) return true;
        if (supposed || GUESSED.test(before) || HABIT.test(clause.slice(found.index))) return false;
        return now !== null || !NOT_HERE.test(clause);
      });
    });
}
