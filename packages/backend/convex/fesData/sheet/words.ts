import type { AskFor, Condition, EquipmentRef, FittedPart, Money, PartRef, Replacement } from "./wire";

/* The contract's values as words a technician reads. A value the contract may
   add later is shown as written. */

export const ASKS_ABOUT: Record<AskFor, string> = {
  brand: "the brand",
  model: "the model number",
  serial: "the serial number",
  voltage: "the voltage",
  phase: "the phase",
  gasType: "the gas type",
  configuration: "the configuration",
  revision: "the revision",
  manufacturedOn: "when it was built",
  quantity: "how many you need",
  query: "which part you mean",
  other: "which of these applies",
};

const KNOWN: Record<string, string> = {
  current: "Still made",
  discontinued: "Discontinued",
  superseded: "Replaced by a newer number",
  active: "Still supplied",
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  backorder: "On backorder",
  special_order: "Special order",
  new: "New",
  refurbished: "Refurbished",
  used: "Used",
  not_stated: "Condition not stated",
};

export const known = (value: string): string => KNOWN[value] ?? value;

export const yesNo = (value: boolean): string => (value ? "Yes" : "No");

export const equipment = (ref: EquipmentRef): string =>
  [`${ref.brand.name} ${ref.model}`, ref.name].filter(Boolean).join(", ");

export const part = (ref: PartRef): string =>
  [`${ref.brand.name} ${ref.partNumber}`, ref.name].filter(Boolean).join(", ");

const times = (quantity: number | null): string => (quantity && quantity > 1 ? ` (quantity ${quantity})` : "");

export const fitted = ({ part: ref, quantity, note }: FittedPart): string =>
  [`${part(ref)}${times(quantity)}`, note].filter(Boolean).join(". ");

const SWAP = {
  one_way: "It works in place of the old part, not the other way round",
  two_way: "Either part works",
  not_stated: "Don't assume the old part still works in its place",
};

export function replacement(to: Replacement): string {
  if (to.kind === "none") {
    return to.why === "still_supplied" ? "Order the same number" : "Gone, with nothing to replace it";
  }
  const order =
    to.kind === "set"
      ? `Order all of: ${to.parts.map((item) => `${part(item.part)}${times(item.quantity)}`).join("; ")}`
      : `Order ${to.kind === "kit" ? "kit " : ""}${part(to.part)}${times(to.quantity)}`;
  /* The source's own sentences often end in a full stop already. */
  return [order, SWAP[to.interchange], ...to.rework].map((line) => line.replace(/\.$/, "")).join(". ");
}

const WHEN = {
  is: (value: string) => `is ${value}`,
  from: (value: string) => `is ${value} or later`,
  after: (value: string) => `is after ${value}`,
  up_to: (value: string) => `is ${value} or earlier`,
  before: (value: string) => `is before ${value}`,
};

export function conditions(when: Condition[]): string {
  if (when.length === 0) return "";
  const each = when.map(({ field, op, value }) => `${ASKS_ABOUT[field]} ${WHEN[op](value)}`);
  return `when ${each.join(" and ")}`;
}

export function money({ amount, currency, kind, packQuantity }: Money): string {
  const figure = currency === "USD" ? `$${amount}` : `${amount} ${currency}`;
  const pack =
    packQuantity === null ? "pack size not stated" : packQuantity > 1 ? `for a pack of ${packQuantity}` : "each";
  return `${figure} ${pack} (${kind} price)`;
}
