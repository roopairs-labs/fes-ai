/** A small random number generator, so a failure can be run again. */
export function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}
type Random = ReturnType<typeof randomFrom>;

const NUMBERS = ["6", "60", "6.5", "1,200", "-4", "3/4", "1 1/2", "10:30", "15%", "WR55X-10943", "2026-12-28", "16×25", "1 200", "(555) 123-4567"];
const LINES = ["Milk: # gallons", "- Freezer # F, cooler # F", "| Filter | # | # |", "Call at #. Order #."];

export function randomNumbers(random: Random): string {
  const line = () => LINES[random(LINES.length)].replace(/#/g, () => NUMBERS[random(NUMBERS.length)]);
  return Array.from({ length: 1 + random(4) }, line).join("\n");
}

/** What a person leaves after a few keys: anywhere, and in numbers most of all. */
export function retyped(random: Random, text: string): string {
  let next = text;
  for (let edit = 0; edit <= random(3); edit += 1) {
    const digits = [...next.matchAll(/\d/g)].map(({ index }) => index + random(2));
    const at = digits.length > 0 && random(4) ? digits[random(digits.length)] : random(next.length + 1);
    const typed = random(3) ? "0123456789.,-/%: ×"[random(18)] : "";
    next = next.slice(0, at) + typed + next.slice(at + (typed ? random(2) : 1));
  }
  return next;
}

/** Every number with its sign, its parts and the letters on it. A dash or a
 *  percent sign that belongs to no number is left out. Written apart from
 *  textMerge.ts, so that one can check the other. */
function numbersIn(text: string): string[] {
  return text
    .replace(/(\d) (?=\d+\/\d|\d{3}(?![\p{L}\d]))/gu, "$1~")
    .replace(/\((\d{3})\) ?(?=\d{3}[-. ]\d{4}(?!\S?[\p{L}\d]))/gu, " $1~")
    .replace(/-{2,}/g, " -")
    .replace(/-(?![\p{L}\d]|\.\d)|(?<![\p{L}\d])-(?=\p{L})/gu, " ")
    .replace(/(?<!\d)×|×(?!\d)/g, " ")
    .replace(/(?<!\d)%|%(?=[\p{L}\d-])/gu, " ")
    .split(/[\s|()]+|(?<!\d)[.,:/]+|[.,:/]+(?!\d)/)
    .filter((part) => /\d/.test(part));
}

export function numbersNobodyWrote(text: string, ...written: string[]): string[] {
  const known = new Set(written.flatMap(numbersIn));
  return numbersIn(text).filter((number) => !known.has(number));
}
