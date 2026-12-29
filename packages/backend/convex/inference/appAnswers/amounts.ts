/* Exact sums for what an app sends. Floats drift (0.1 + 0.2), and a total is
   the last place to be a cent off, so amounts are whole numbers with a scale. */

export type Amount = { units: bigint; scale: number };
/** An amount as the app wrote it, with the currency when it named one. */
export type ReadAmount = { amount: Amount; currency?: string };

// The web app compiles this too, for browsers without the short way to write these.
const NONE = BigInt(0);
const TEN = BigInt(10);
const MAX_AMOUNT_CHARS = 64;
const MAX_EXPONENT = 30;

const PLAIN_NUMBER = /^([+-]?)(\d*)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i;
const SIGN = String.raw`(?:(?:[A-Z]{1,2})?\$|\p{Sc}|kr|zł|Kč|Ft)`;
const CODE = "[A-Z]{3}";
const DIGITS = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+`;
const WRITTEN_AMOUNT = new RegExp(
  `^([+-])?\\s*(${SIGN}|${CODE})?\\s*([+-])?\\s*(${DIGITS})\\s*(${SIGN}|${CODE})?\\s*(-)?$`,
  "u",
);

/** Three capitals can also be a unit (PCS, LBS), so only real codes count. */
const CURRENCY_CODES = new Set(
  (
    "AED ARS AUD BGN BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP HKD HUF IDR ILS INR ISK JPY KES KRW KWD " +
    "MAD MXN MYR NGN NOK NZD PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD THB TRY TWD UAH USD UYU VND ZAR"
  ).split(" "),
);

function plainNumber(text: string): Amount | null {
  const [, sign, whole, fraction = "", exponent = "0"] = PLAIN_NUMBER.exec(text) ?? [];
  if (whole === undefined || !(whole || fraction)) return null;
  const shift = Number(exponent);
  if (Math.abs(shift) > MAX_EXPONENT) return null;
  const units = BigInt(`${sign === "-" ? "-" : ""}${whole}${fraction}`);
  const scale = fraction.length - shift;
  return scale >= 0 ? { units, scale } : { units: units * TEN ** BigInt(-scale), scale: 0 };
}

/** The amount in a value, or null for anything that isn't clearly one. A comma
 *  only counts between thousands: "12,50" could be twelve and a half, so it is
 *  left for the caller to report. */
export function readAmount(value: unknown): ReadAmount | null {
  if (typeof value === "number") {
    // JSON has already rounded a whole number this large.
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) return null;
    const amount = plainNumber(String(value));
    return amount && { amount };
  }
  if (typeof value !== "string" || value.length > MAX_AMOUNT_CHARS) return null;
  const text = value.replace(/\u2212/g, "-").trim();
  const inBrackets = /^\((.+)\)$/.exec(text)?.[1];
  const match = WRITTEN_AMOUNT.exec(inBrackets ?? text);
  if (!match) return null;
  const [, first, before, second, digits, after, last] = match;
  const signs = [first, second, last, inBrackets && "-"].filter(Boolean);
  if (signs.length > 1 || (before && after && before !== after)) return null;
  const currency = before ?? after;
  if (currency && /^[A-Z]{3}$/.test(currency) && !CURRENCY_CODES.has(currency)) return null;
  const amount = plainNumber(`${signs.includes("-") ? "-" : ""}${digits.replaceAll(",", "")}`);
  return amount && { amount, ...(currency ? { currency } : {}) };
}

const unitsAt = ({ units, scale }: Amount, wanted: number) => units * TEN ** BigInt(wanted - scale);

export const ZERO: Amount = { units: NONE, scale: 0 };

export function addAmounts(a: Amount, b: Amount): Amount {
  const scale = Math.max(a.scale, b.scale);
  return { units: unitsAt(a, scale) + unitsAt(b, scale), scale };
}

export function compareAmounts(a: Amount, b: Amount): number {
  const scale = Math.max(a.scale, b.scale);
  const difference = unitsAt(a, scale) - unitsAt(b, scale);
  return difference === NONE ? 0 : difference > NONE ? 1 : -1;
}

export function formatAmount({ units, scale }: Amount): string {
  const digits = String(units < NONE ? -units : units).padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${units < NONE ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}
