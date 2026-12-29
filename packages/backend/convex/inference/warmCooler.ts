/* Whether what a person wrote is about a cooler or freezer running warm. Two
   readings of it. The wide one holds back the reminder of their skills: a wrong
   match costs one reminder. The careful one decides what the person is shown,
   so there a number has to read as a temperature, and thawing food on purpose
   is ordinary prep. */

const COLD_UNIT =
  /\b(?:walk[- ]?ins?|reach[- ]?ins?|coolers?|freezers?|fridges?|refrigerators?|refrigeration|prep table|make[- ]?table|lowboy|chiller|ice ?box|cold (?:room|storage|case|box)|deli case|display case|reefer|cuarto fr[ií]o|c[aá]mara fr[ií]a|refris?|refrigerador(?:es)?|nevera|hielera|congelador(?:es)?|enfriador|frigor[ií]fico)\b/i;
const FREEZER = /\b(?:freezers?|congelador(?:es)?)\b/i;

/* The wide reading. */

/** Words for warm, not cooling, thawing or stopped. */
const RUNNING_WARM =
  /\b(?:warm\w*|hot|(?:not|isn'?t|ain'?t|stopped|won'?t|quit|no longer) (?:(?:getting|staying|keeping|holding) )?(?:cold|cool(?:ing)?|freez\w+|holding|hold temp)|thaw\w*|melt\w*|died|dead|(?:is|went|goes) (?:down|out)|lost power|power (?:is |went )?out|(?:high|rising) temp\w*|temp\w* (?:is |are )?(?:high|up|rising|climbing)|out of temp|calient\w+|tibi[oa]s?|no (?:est[aá] )?(?:enfr[ií]\w*|fr[ií][oa]|congel\w*)|descongel\w+|se apag\w+)(?![a-záéíóú])/i;

/** A reading above 41F, unit glued on or not. Not a price, a time or a ZIP. */
const HIGH_NUMBER = /(?<![$\d.:])\b(?:4[2-9]|[5-9]\d|1[0-7]\d)(?![:\d])|\b(?:fifty|sixty|seventy|eighty|ninety|hundred)\b/i;
/** The same in Celsius: above 5. */
const HIGH_CELSIUS = /(?<![-\d.])\b(?:[6-9]|[1-3]\d)\s*(?:(?:°|º|degrees?|grados)\s*)?(?:c\b|celsius|cent[ií]grados)/i;
/** A freezer above zero: a number with degrees, or after words that give a reading. */
const FREEZER_DEGREES = /(?<![-$\d.:]|minus |below |negative )\b(?:[1-9]|[1-3]\d|4[01])\s*(?:°|º|degrees?\b|deg\b|f\b|grados\b)(?!\s*(?:below|bajo))/i;
const FREEZER_STATED =
  /\b(?:at|reading|reads?|is|it'?s|says|shows?|showing|temp(?:erature)?|up to|est[aá] (?:a|en)|marca)\s*[:=]?\s*(?:[1-9]|[1-3]\d|4[01])(?![\d:/%-]|\.\d|\s*(?:[ap]m\b|below|bajo))/i;

const WARM_SIGNS = [RUNNING_WARM, HIGH_NUMBER, HIGH_CELSIUS];
const WARM_FREEZER_SIGNS = [FREEZER_DEGREES, FREEZER_STATED];

/** The unit and the reading may be in different sentences, or messages. */
export const mentionsWarmCooler = (text: string) =>
  (COLD_UNIT.test(text) && WARM_SIGNS.some((sign) => sign.test(text))) ||
  (FREEZER.test(text) && WARM_FREEZER_SIGNS.some((sign) => sign.test(text)));

/* The careful reading. */

const STOPPED_COOLING =
  /\b(?:warm(?:er|ing)?|(?:is|it'?s|too|running|getting|feels) hot(?! (?:sauce|water|food|line))|(?:not|isn'?t|ain'?t|stopped|won'?t|quit|no longer) (?:(?:getting|staying|keeping|holding) )?(?:cold|cool(?:ing)?|holding|hold temp)|died|(?:is|went) (?:down|out)|lost power|power (?:is |went )?out|(?:high|rising) temp\w*|out of temp|caliente|tibi[oa]|no (?:est[aá] )?(?:enfr[ií]\w*|fr[ií][oa])|se apag\w+)(?![a-záéíóú])/i;
const THAWED =
  /\bfreezer\b[^.?!\n]{0,40}\bthaw(?:ed|ing)\b|\b(?:everything|food|product|meat|stock)\b[^.?!\n]{0,30}\b(?:has thawed|have thawed|thawed out|is thawing|are thawing|started thawing)|\beverything\b[^.?!\n]{0,30}\bthawed\b|\bse (?:est[aá]n? )?descongel(?:ó|o|aron|ando)(?![a-z])/i;

/** After a number, what shows it is counting something. */
const COUNTED =
  "list|cases?|boxes|lbs?|pounds|covers|guests|dollars|bucks|doors?|shelves|feet|ft|[ap]m\\b|min|hours?|days?|weeks?|years?|inch|in\\b(?! (?:the|my|our))|oz|gallons?|units?";
const GIVES_A_READING =
  "\\b(?:at|reading|reads?|is|was|it'?s|temp(?:erature)?(?: check| log| reading)?|showing|shows|says|hit|logged|(?:up|got|went|climbed|rose) to|walk[- ]?in|reach[- ]?in|cooler|fridge|refrigerator|freezer|est[aá] (?:a|en)|marca)|[ap]m:";
/** A number after words that give a reading, and not counting something. */
const reading = (numbers: string) =>
  new RegExp(`(?:${GIVES_A_READING})[\\s,:=]{1,3}(?:${numbers})\\b(?![\\d:./$%-]|\\s*(?:${COUNTED}))`, "i");

/** A reading above 41F written with its unit. */
const IN_DEGREES =
  /(?<![$\d.,:-])\b(?:4[2-9]|[5-9]\d|1[0-7]\d)\s*(?:°|º|degrees?\b|deg\b|f\b|grados\b)|\b(?:fifty|sixty|seventy|eighty|ninety|hundred) degrees\b/i;
const STATED = reading("4[2-9]|[5-9]\\d|1[0-7]\\d|fifty|sixty|seventy|eighty|ninety");
const STATED_FREEZER = reading("[1-9]|[1-3]\\d|4[01]");

const SIGNS = [STOPPED_COOLING, THAWED, IN_DEGREES, STATED, HIGH_CELSIUS];
const FREEZER_SIGNS = [FREEZER_DEGREES, STATED_FREEZER];

/** Words that say warm and are not about the cooler being warm now. */
const NOT_WARM =
  /\b(?:not|no longer|isn'?t|never)\s+(?:too |running |getting |est[aá] )?(?:warm(?:er|ing)?|hot|thawed|thawing|caliente)\b|\b(?:food|plate|bun|chip|tortilla|soup|rice|holding) warmers?\b/gi;

export function reportsWarmCooler(text: string) {
  const said = text.replace(NOT_WARM, " ");
  return (
    (COLD_UNIT.test(said) && SIGNS.some((sign) => sign.test(said))) ||
    (FREEZER.test(said) && FREEZER_SIGNS.some((sign) => sign.test(said)))
  );
}
