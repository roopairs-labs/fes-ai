/* Whether what a person wrote could be about a cooler or freezer running warm.
   It only ever holds back the reminder of their skills, so it reads widely: a
   wrong match costs one reminder, a miss can cost the food safety advice. */

const COLD_UNIT =
  /\b(?:walk[- ]?ins?|reach[- ]?ins?|coolers?|freezers?|fridges?|refrigerators?|refrigeration|prep table|make[- ]?table|lowboy|chiller|ice ?box|cold (?:room|storage|case|box)|deli case|display case|reefer|cuarto fr[ií]o|c[aá]mara fr[ií]a|refris?|refrigerador(?:es)?|nevera|hielera|congelador(?:es)?|enfriador|frigor[ií]fico)\b/i;
const FREEZER = /\b(?:freezers?|congelador(?:es)?)\b/i;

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
