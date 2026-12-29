/* Whether a message is about a cooler or freezer running warm. Two readings of
   it: a wide one for staying out of the way, where a wrong match costs nothing,
   and a careful one for what the person is shown. */

const COLD_UNIT =
  /\b(?:walk[- ]?in|reach[- ]?in|cooler|freezer|fridge|refrigerator|prep table|lowboy|cuarto fr[ií]o|c[aá]mara fr[ií]a|refri(?:gerador)?|nevera|hielera|congelador)\b/i;
const RUNNING_WARM =
  /\b(?:warm(?:er|ing)?|running hot|too hot|(?:not|isn'?t|stopped|won'?t) (?:cold|cool(?:ing)?|holding|hold temp)|caliente|tibi[oa]|no (?:est[aá] )?(?:enfr[ií]a(?:ndo)?|fr[ií][oa]))\b/i;

/* The wide reading. */
const ANY_THAW = /\b(?:thaw(?:ed|ing)?|descongel\w+)\b/i;
const ANY_HIGH_NUMBER = /(?<![$\d.:])\b(?:4[2-9]|[5-9]\d)\b(?![:\d])/;

/* The careful one: a number has to read as a temperature, and thawing food on
   purpose is ordinary prep. */
const THAWED =
  /\bfreezer\b[^.?!\n]{0,40}\bthaw(?:ed|ing)\b|\b(?:everything|food|product|meat|stock)\b[^.?!\n]{0,30}\b(?:has thawed|have thawed|thawed out|is thawing|are thawing|started thawing)|\beverything\b[^.?!\n]{0,30}\bthawed\b|\bse (?:est[aá]n? )?descongel(?:ó|o|aron|ando)(?![a-z])/i;
/** A reading above 41F written with its unit. */
const IN_DEGREES = /(?<![$\d.,:-])\b(?:4[2-9]|[5-9]\d)\s*(?:°|º|degrees?\b|deg\b|f\b|grados\b)/i;
/** The same without one: after words that give a reading, and not counting something. */
const STATED =
  /(?:\b(?:at|reading|reads?|is|was|it'?s|temp(?:erature)?|showing|shows|says|hit|logged|(?:up|got|went|climbed|rose) to|walk[- ]?in|reach[- ]?in|cooler|fridge|refrigerator|freezer|est[aá] (?:a|en)|marca))[\s,:=]{1,3}(?:4[2-9]|[5-9]\d)\b(?![\d:./$%-]|\s*(?:list|cases?|boxes|lbs?|pounds|covers|guests|dollars|bucks|[ap]m\b|min|hours?|days?|weeks?|years?|inch|in\b|oz|gallons?|units?))/i;
const WARM_FREEZER = /\bfreezer\b[^.?!\n]*(?<![$\d.,:-])\b(?:1[5-9]|[23]\d|4[01])\s*(?:°|degrees|f\b)/i;

/** Words that say warm and are not about the cooler being warm now. */
const NOT_WARM =
  /\b(?:not|no longer|isn'?t|never)\s+(?:too |running |getting |est[aá] )?(?:warm(?:er|ing)?|hot|thawed|thawing|caliente)\b|\b(?:food|plate|bun|chip|tortilla|soup|rice|holding) warmers?\b/gi;

export const mentionsWarmCooler = (text: string) =>
  (COLD_UNIT.test(text) && (RUNNING_WARM.test(text) || ANY_THAW.test(text) || ANY_HIGH_NUMBER.test(text))) ||
  WARM_FREEZER.test(text);

export function reportsWarmCooler(text: string) {
  const said = text.replace(NOT_WARM, " ");
  const warm = [RUNNING_WARM, THAWED, IN_DEGREES, STATED].some((sign) => sign.test(said));
  return (COLD_UNIT.test(said) && warm) || WARM_FREEZER.test(said);
}
