/* Whether what a person wrote may mean that food is not being kept cold. The
   reminder of their skills is held back when it may, so this leans that way: a
   missed skill is fine, a missed food safety reply is not. It asks whether
   anything suggests trouble, not whether a known phrase appears. Food is held to
   more than equipment: named with any time, temperature or place, it is enough. */

const STORAGE =
  /\b(?:walk[- ]?ins?|reach[- ]?ins?|coolers?|freezers?|fridges?|refrigerators?|refrigeration|prep tables?|make[- ]?tables?|lowboys?|chillers?|ice ?box(?:es)?|cold (?:rooms?|storage|case|box|table|well)|deli case|display case|reefers?|cuartos? fr[ií]os?|c[aá]maras? fr[ií]as?|mesas? fr[ií]as?|mesa de preparaci[oó]n|refris?|refrigerador(?:es)?|neveras?|hieleras?|congelador(?:es)?|enfriador(?:es)?|frigor[ií]ficos?)(?![a-záéíóúñ])/gi;
const FREEZER = /\b(?:freezers?|congelador(?:es)?)\b/i;

/* Food, and food being held when no unit is named. */
const FOOD =
  /\b(?:foods?|product|stuff|inventory|deliver(?:y|ies)|leftovers?|prep|batch|perishables|meats?|chicken|chx|beef|pork|lamb|veal|turkey|ham|bacon|sausages?|steaks?|ribs?|brisket|burgers?|patties|meatballs|wings|carnitas|birria|pastor|barbacoa|deli|fish|salmon|tuna|cod|halibut|seafood|shrimp|prawns?|oysters?|clams?|mussels?|crab|lobster|scallops?|sushi|ceviche|dairy|milk|cream|butter|cheese|queso|yogh?urt|eggs?|custard|mayo(?:nnaise)?|aioli|dressing|sauces?|salsa|guac(?:amole)?|hummus|pico|gravy|stock|broth|soups?|chili|stew|beans|rice|pasta|noodles|lasagna|potato(?:es)?|salad|c?ole ?slaw|slaw|lettuce|greens|spinach|tomato(?:es)?|onions?|melons?|fruit|produce|vegg?ies|vegetables?|dough|batter|tofu|tamales|dumplings|sandwich(?:es)?|pizza|ice cream|gelato|sorbet|desserts?|bread|pudding|tiramisu|mascarpone|mousse|flan|cake|cheesecake|pies?|pastr(?:y|ies)|frosting|ricotta|mozzarella|feta|parmesan|mac|casserole|quiche|omelett?es?|hollandaise|bearnaise|pesto|vinaigrette|ranch|marinara|bisque|chowder|ramen|pho|curry|tacos?|burritos?|quesadillas?|nachos|enchiladas?|pozole|menudo|mole|tortillas?|chiles|elote|poke|tartare|prosciutto|salami|pepperoni|mise|cambro|hotel pan|sides|entr[eé]es?|appetizers?|pastel(?:es)?|postres?|tres leches|comida|producto|mercanc[ií]a|pedido|entrega|sobras|carne|res|pollo|cerdo|puerco|cordero|pavo|jam[oó]n|tocino|chorizo|salchichas?|bistec|costillas?|alb[oó]ndigas|pescado|salm[oó]n|at[uú]n|mariscos|camar[oó]n(?:es)?|pulpo|ostiones|leche|crema|mantequilla|yogur|huevos?|aderezo|mayonesa|sopa|caldo|frijoles|arroz|papas?|ensalada|lechuga|verduras?|fruta|jitomates?|masa|cebollas?|aguacates?|alimentos)(?![a-záéíóúñ])/i;
const HELD =
  /\b(?:holding|held|sat|sitting|left|kept|keeping|stored|storing|overnight|on the (?:counter|line|dock)|afuera|fuera|qued[oó]|guardad[oa]s?|dejad[oa]s?|toda la noche|sin refriger\w*|en el mostrador)(?![a-záéíóúñ])/i;

/** Out where it should not be: enough by itself, whatever the food is called. */
const LEFT_OUT =
  /\b(?:(?:sat|sitting) (?:on|by|under|next to)|(?:sat|sits?|sitting|left|leaving|been|stayed|staying) (?:it |them )?(?:out(?! of (?!the (?:walk|cooler|fridge|freezer|reach|cold|ice)))|on the (?:counter|line|dock|table|floor))|out (?:all (?:night|day)|overnight|of the (?:cold|walk|cooler|fridge|refrigerator|freezer|reach|ice))|on the counter|room temp\w*|(?:not|never) (?:been )?(?:refrigerated|put away|chilled)|unrefrigerated|sin refriger[a-z]*|sin hielo|(?:dej[a-záéíóú]*|qued[a-záéíóú]*|est[aá]n?|estuvo) (?:a)?fuera|fuera del (?:refri|refrigerador|cuarto|congelador)|en el mostrador|al tiempo|temperatura ambiente)(?![a-záéíóúñ])/i;

/* What, beside a food's name, is enough: when, how long, how warm, where it was
   kept, or whether it is still good. */
const ABOUT_WHEN =
  /\b(?:over ?night|tonight|night|today|yesterday|morning|noon|afternoon|evening|lunch|breakfast|dinner|shift|since|until|till?|ago|last|long|all day|hours?|hrs?|minutes?|mins?|days?|weeks?|mon|tues?|wed|thur?s?|fri|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)day|o'?clock|\d{1,2}(?::\d\d)? ?[ap]\.?m|\d{1,2}:\d\d|\d+ ?h|old|still|date[ds]?|noche|anoche|ayer|hoy|ma[nñ]ana|tarde|mediod[ií]a|desde|hace|horas?|minutos?|d[ií]as?|semanas?|rato|todav[ií]a|a[uú]n|turno|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)(?![a-záéíóúñ])/i;
const ABOUT_WHERE =
  /\b(?:left|leave|leaving|sat|sits?|sitting|set|put|out|outside|counter|table|floor|dock|truck|van|car|trunk|porch|alley|line|window|shelf|room|sink|stove|oven|steam|warmer|keep|keeping|kept|stor(?:e|ed|es|ing|age)|held|hold(?:s|ing)?|forg[eo]t[a-z]*|delivered|arrived|came|showed up|dropped off|received|dej[a-záéíóú]*|qued[a-záéíóú]*|sac[a-záéíóú]*|olvid[a-záéíóú]*|fuera|afuera|mostrador|mesa|piso|cami[oó]n(?:eta)?|carro|estufa|horno|l[ií]nea|guard[a-záéíóú]*|lleg[oó]|llegaron|entreg[a-záéíóú]*|recib[a-záéíóú]*)(?![a-záéíóúñ])/i;
const ABOUT_HOW_WARM =
  /\b(?:warm\w*|hot\w*|heat\w*|cold|cool\w*|chill\w*|froz\w*|freez\w*|thaw\w*|defrost\w*|melt\w*|temps?|temperature|degrees?|deg|\d+ ?f|calient[a-záéíóú]*|calor|tibi[oa]s?|fr[ií][oa]s?|fresc[oa]s?|hel[oa]d[a-z]*|congel[a-záéíóú]*|descongel[a-záéíóú]*|temperatura|grados)(?![a-záéíóúñ])|°/i;
const ABOUT_STILL_GOOD =
  /\b(?:good|ok|okay|fine|safe|unsafe|use|usable|serve|eat|toss(?:ed)?|throw|threw|pitch|trash|dump|waste|bad|off|smell\w*|sour|spoil\w*|rott?en|slim[ey]|mou?ld\w*|expired?|sick|sirve|usar|servir|comer|tirar|tiro|botar|boto|basura|buen[oa]s?|bien|segur[a-záéíóú]*|mal[oa]?|huele|agri[oa]|perder|podrid[a-záéíóú]*|vencid[a-záéíóú]*|enferm[a-záéíóú]*)(?![a-záéíóúñ])/i;

/** Words that suggest trouble, read with the names of the units taken out. */
const TROUBLE = new RegExp(
  `\\b(?:${[
    // Anything said not to be so, or to be wrong.
    "not|no|never|cannot|stopped|quit|[a-z]+n't|isnt|wont|cant|doesnt|didnt|aint|arent|wasnt|wrong|problems?|issues?|troubles?|weird|strange|acting up|nois(?:e|y)|leak\\w*|icing|iced (?:up|over)|frost\\w*|left open|stuck open|propped open",
    // Warm, heating or going up.
    "warm\\w*|lukewarm|hot\\w*|heat\\w*|sweat\\w*|ris(?:e|es|ing|en)|rose|climb\\w*|creep\\w*|spik\\w*|high(?:er)?|(?:going|went|goes|gone|is|it'?s|shot|crept|temps?) up",
    // Not cold.
    "cold\\w*|cool\\w*|chill\\w*|freez\\w*",
    // Thawing, melting or spoiling.
    "thaw\\w*|defrost\\w*|melt\\w*|soft|mushy|spoil\\w*|sour|rot(?:ten|ting)?|smell\\w*|stink\\w*|odou?r|slim[ey]|mold\\w*|bad|expired",
    // Down, off or broken.
    "down|off|broke\\w*|busted|dead|died|dying|quit|fail\\w*|out of (?:order|temp\\w*|range)|(?:went|is|it'?s|goes|going|power) out|(?:lost|no) power|outage|unplugged|tripped",
    // Food safety itself.
    "safe\\w*|unsafe|sick|danger\\w*|discard\\w*|throw\\w*|toss\\w*|health",
    // Spanish.
    "calient[a-záéíóúñ]*|calor|calent[a-záéíóúñ]*|tibi[a-záéíóúñ]*|fr[ií][oa]s?|enfr[ií][a-záéíóúñ]*|congel[a-záéíóúñ]*|descongel[a-záéíóúñ]*|derrit[a-záéíóúñ]*|suda[a-záéíóúñ]*|sub(?:e|i[oó]|iendo|ido)|alt[oa]s?|perder|podrid[a-záéíóúñ]*|huele|apest[a-záéíóúñ]*|agri[oa]|apag[a-záéíóúñ]*|descompuest[a-záéíóúñ]*|da[nñ]ad[a-záéíóúñ]*|rot[oa]s?|mal[oa]?|se (?:fue|cay[oó]) la (?:luz|corriente)|sin (?:luz|corriente|electricidad)|problema[a-záéíóúñ]*|rar[oa]|falla[a-záéíóúñ]*|ruido|gote[a-záéíóúñ]*|fuga|suave|bland[oa]s?|no (?:\\w+ ){0,2}(?:funciona[a-záéíóúñ]*|sirve|prende|enciende|arranca|mantiene)|segur[a-záéíóúñ]*|enferm[a-záéíóúñ]*|tir(?:ar|o|amos|en)|desech[a-záéíóúñ]*|vencid[a-záéíóúñ]*",
  ].join("|")})(?![a-záéíóúñ])`,
  "i",
);

/* Numbers. One is read as a temperature unless it is clearly something else. */

/** Before it: a price, a label, or the rest of a time, date or phone number. */
const NOT_AFTER = String.raw`(?<![$#\d]|\d[.,:/]|[a-z]-|\d{3}-|\b(?:unit|model|table|station|order|invoice|ticket|po|suite|item) )`;
/** After it: the thing it counts, times or measures. */
const NOT_BEFORE = String.raw`(?![\d:/%]|-\d{3}|(?:st|nd|rd|th)\b|\s*(?:cases?|box(?:es)?|bags?|trays?|pans?|racks?|lbs?|pounds?|covers|guests|people|orders|items|dollars|bucks|cents|inch(?:es)?|feet|foot|ft|oz|ounces|gal(?:lons?)?|quarts?|qts?|units?|pcs|pieces|napkins|shel(?:f|ves)|doors?|hours?|hrs?|minutes?|mins?|days?|weeks?|months?|years?|a\.?m|p\.?m|o'?clock|d[oó]lares|cajas?|libras?|horas?|minutos?|d[ií]as?|personas|piezas|puertas?|pulgadas)(?![a-z]))`;
const numbers = (range: string) => new RegExp(`${NOT_AFTER}\\b(?:${range})${NOT_BEFORE}`, "i");

/** Above 41F, with its unit or without. */
const ABOVE_41F = numbers(String.raw`41\.\d*[1-9]\d*|4[2-9]|[5-9]\d|[1-9]\d\d`);
const IN_WORDS =
  /\b(?:forty[- ](?:two|three|four|five|six|seven|eight|nine)|fifty|sixty|seventy|eighty|ninety|hundred|cincuenta|sesenta|setenta|ochenta|noventa|cien)\b/i;
/** Above 5C. */
const ABOVE_5C = /(?<![-−\d.])\b(?:[6-9]|[1-3]\d|4[01])\s*(?:(?:°|º|degrees?|grados)\s*)?(?:c\b|celsius|cent[ií]grados)/i;
/** In a freezer, anything above zero. */
const ABOVE_ZERO = numbers(String.raw`(?<![-−]|minus |below |negative |menos )(?:[1-9]|[1-3]\d|4[01])(?!\s*(?:below|under|bajo))`);
/** A reading of 6 to 32 is below freezing in F, so it was likely meant in C. */
const LIKELY_C = new RegExp(
  String.raw`\b(?:at|reading|reads?|is|it'?s|says|shows|showing|est[aá] (?:a|en)|marca) (?:[6-9]|[12]\d|3[0-2])(?!\d|\.\d|\s*(?:°\s*)?f\b)${NOT_BEFORE}`,
  "i",
);
/** Restaurant for "we're out of it", not a reading. */
const EIGHTY_SIXED = /\b86(?:'?d\b|ed\b| the\b| list\b| board\b)/gi;

/** Equipment in trouble, or food left out. */
function showsWarmFood(text: string, read: string) {
  if (LEFT_OUT.test(text)) return true;
  const rest = read.replace(STORAGE, " ");
  if (rest === read && !(FOOD.test(rest) && HELD.test(rest))) return false;
  return (
    [TROUBLE, ABOVE_41F, IN_WORDS, ABOVE_5C, LIKELY_C].some((sign) => sign.test(rest)) ||
    (FREEZER.test(text) && ABOVE_ZERO.test(rest))
  );
}

/** What holding a person's own skills goes by (ownSkillsHold.ts). The wider food
 *  rule below is for the reminder alone: it would hold them on an 86 list. */
export const reportsWarmFood = (text: string) => showsWarmFood(text, text.replace(EIGHTY_SIXED, " "));

export function mayBeWarmFood(text: string) {
  const read = text.replace(EIGHTY_SIXED, " ");
  if (showsWarmFood(text, read)) return true;
  // A prep table is no food, so units come out before food is looked for. A unit
  // beside food says where it is.
  const rest = read.replace(STORAGE, " ");
  if (!FOOD.test(rest)) return false;
  const signs = [ABOUT_WHEN, ABOUT_WHERE, ABOUT_HOW_WARM, ABOUT_STILL_GOOD, ABOVE_41F, IN_WORDS, ABOVE_5C];
  return rest !== read || signs.some((sign) => sign.test(rest));
}

/** Any food or cold storage at all, in trouble or not. */
export const namesFoodOrStorage = (text: string) => text.search(STORAGE) >= 0 || FOOD.test(text);
