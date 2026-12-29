/* Whether what a person wrote may mean that food is not being kept cold. The
   reminder of their skills is held back when it may, so this leans that way: a
   missed skill is fine, a missed food safety reply is not. It asks whether
   anything suggests trouble, not whether a known phrase appears. */

const STORAGE =
  /\b(?:walk[- ]?ins?|reach[- ]?ins?|coolers?|freezers?|fridges?|refrigerators?|refrigeration|prep tables?|make[- ]?tables?|lowboys?|chillers?|ice ?box(?:es)?|cold (?:rooms?|storage|case|box|table|well)|deli case|display case|reefers?|cuartos? fr[ií]os?|c[aá]maras? fr[ií]as?|mesas? fr[ií]as?|mesa de preparaci[oó]n|refris?|refrigerador(?:es)?|neveras?|hieleras?|congelador(?:es)?|enfriador(?:es)?|frigor[ií]ficos?)(?![a-záéíóúñ])/gi;
const FREEZER = /\b(?:freezers?|congelador(?:es)?)\b/i;

/* Food being held, when no unit is named. */
const FOOD =
  /\b(?:food|product|meat|chicken|beef|pork|fish|seafood|shrimp|dairy|milk|eggs?|cheese|produce|rice|soup|sauce|leftovers|perishables|comida|producto|carne|pollo|pescado|mariscos|leche|huevos?|queso|arroz|sopa|salsa|alimentos)\b/i;
const HELD =
  /\b(?:holding|held|sat|sitting|left|kept|keeping|stored|storing|overnight|on the (?:counter|line|dock)|afuera|fuera|qued[oó]|guardad[oa]s?|dejad[oa]s?|toda la noche|sin refriger\w*|en el mostrador)(?![a-záéíóúñ])/i;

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

export function mayBeWarmFood(text: string) {
  const rest = text.replace(STORAGE, " ");
  const namesStorage = rest !== text;
  if (!namesStorage && !(FOOD.test(text) && HELD.test(text))) return false;
  const read = rest.replace(EIGHTY_SIXED, " ");
  return (
    [TROUBLE, ABOVE_41F, IN_WORDS, ABOVE_5C, LIKELY_C].some((sign) => sign.test(read)) ||
    (FREEZER.test(text) && ABOVE_ZERO.test(read))
  );
}
