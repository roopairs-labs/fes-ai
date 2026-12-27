/** A surrogate without its other one. The `u` flag reads a whole emoji as one character. */
const HALF = /\p{Surrogate}/gu;

/**
 * The same value, with half an emoji left out of any text in it. JavaScript
 * keeps an emoji as two halves, and Convex refuses text that has only one of
 * them, which is what a cut at a length or in the middle of a stream can leave.
 */
export function wholeText<T>(value: T): T {
  if (typeof value === "string") return value.replace(HALF, "") as T;
  if (Array.isArray(value)) return value.map(wholeText) as T;
  if (value === null || typeof value !== "object") return value;
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, wholeText(inner)])) as T;
}
