import type { GetReplacementsOutput, PartRef, Replacement, Source } from "./sheet/wire";

/* The contract's rules for a replacement, which its JSON Schema can't hold: the
   chain is one connected path from the number asked about, and a confirmed
   replacement says exactly what that path leads to. */

/** Part id to how many of it, or null where a source doesn't say. */
type Order = Map<string, number | null>;

type Confirmed = Extract<GetReplacementsOutput["replacement"], { certainty: "confirmed" }>;

function ordered(to: Replacement): { part: PartRef; quantity: number | null }[] {
  if (to.kind === "none") return [];
  return to.kind === "set" ? to.parts : [{ part: to.part, quantity: to.quantity }];
}

function add(order: Order, id: string, quantity: number | null) {
  const had = order.get(id);
  if (had === undefined) order.set(id, quantity);
  else order.set(id, had === null || quantity === null ? null : had + quantity);
}

/** What is left to order after every step, with quantities multiplied through.
 *  Null when a step doesn't follow from the ones before it. */
function follow(asked: string, chain: GetReplacementsOutput["chain"]): Order | null {
  const order: Order = new Map([[asked, 1]]);
  for (const { from, to } of chain) {
    const wanted = order.get(from.id);
    if (wanted === undefined) return null;
    order.delete(from.id);
    for (const { part, quantity } of ordered(to)) {
      add(order, part.id, wanted === null || quantity === null ? null : wanted * quantity);
    }
  }
  return order;
}

/** One id stands for one part number, everywhere in the answer. */
function namesAgree({ part, chain, replaces, replacement }: GetReplacementsOutput): boolean {
  const steps = [...chain, ...replaces];
  const parts = [
    part,
    ...steps.flatMap(({ from, to }) => [from, ...ordered(to).map((item) => item.part)]),
    ...(replacement.certainty === "confirmed" ? ordered(replacement.value).map((item) => item.part) : []),
  ];
  const numbers = new Map<string, string>();
  const ids = new Map<string, string>();
  return parts.every(({ id, brand, partNumber }) => {
    const number = JSON.stringify([brand.name, partNumber]);
    if ((numbers.get(id) ?? number) !== number || (ids.get(number) ?? id) !== id) return false;
    numbers.set(id, number);
    ids.set(number, id);
    return true;
  });
}

const sameList = (left: string[], right: string[]): boolean => {
  const [a, b] = [new Set(left), new Set(right)];
  return a.size === b.size && [...a].every((item) => b.has(item));
};

const sameSource = (a: Source, b: Source): boolean =>
  a.name === b.name && a.url === b.url && a.locator === b.locator;

const rework = (to: Replacement): string[] => (to.kind === "none" ? [] : to.rework);

const twoWay = (to: Replacement): boolean => to.kind !== "none" && to.interchange === "two_way";

/** Its parts and quantities, every step's rework, the weakest step's swap, the
 *  last step's source and the oldest step's date. */
function differs(
  { value, source, checkedAt }: Confirmed,
  order: Order,
  chain: GetReplacementsOutput["chain"],
): string | null {
  const last = chain.at(-1);
  if (!last) return value.kind === "none" ? null : "an order with no chain behind it";

  const parts = ordered(value);
  if (parts.length !== order.size || parts.some(({ part, quantity }) => order.get(part.id) !== quantity)) {
    return "not the parts and quantities its chain leads to";
  }
  if (!sameList(rework(value), chain.flatMap((step) => rework(step.to)))) return "not the rework its chain names";
  if (twoWay(value) !== chain.every((step) => twoWay(step.to))) return "not the swap its weakest step allows";
  if (!sameSource(source, last.source)) return "not the last step's source";
  const oldest = chain.map((step) => step.checkedAt).sort()[0];
  return checkedAt === oldest ? null : "not the oldest step's date";
}

/** Null when a replacement answer keeps the rules. */
export function brokenChain(output: GetReplacementsOutput): string | null {
  const { part, chain, replacement } = output;
  const fail = (why: string) => `replacement: ${why}`;

  const order = follow(part.id, chain);
  if (!order) return fail("a chain that doesn't connect");
  if (!namesAgree(output)) return fail("one part under two ids or numbers");
  if (replacement.certainty !== "confirmed") return null;

  const listed = ordered(replacement.value).map((item) => item.part.id);
  if (new Set(listed).size !== listed.length) return fail("a part listed twice");
  const why = differs(replacement, order, chain);
  return why ? fail(why) : null;
}
