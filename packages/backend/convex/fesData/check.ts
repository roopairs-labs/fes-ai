import { z } from "zod";

import contract from "./contract/fes-data-contract.v1.json";

/* Holds a value to the contract. Objects are strict: a field the contract
   doesn't name makes the whole answer an unknown shape, so nothing unchecked
   is ever passed on. */

export const CONTRACT = contract;

type Schema = Record<string, unknown>;

/** The one condition the contract writes into its schemas, that a question no
 *  tool takes leads somewhere. zod can't compile it, and rules.ts holds every
 *  tool to it anyway. Any other condition is left in, for zod to refuse. */
const isOtherCondition = (node: object): boolean =>
  "if" in node && JSON.stringify(node.if) === '{"properties":{"askFor":{"const":"other"}}}';

function strict(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strict);
  if (!node || typeof node !== "object") return node;
  const dropped = isOtherCondition(node) ? ["if", "then"] : [];
  const copy = Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !dropped.includes(key))
      .map(([key, value]) => [key, strict(value)]),
  );
  const isObject = copy.type === "object" && "properties" in copy;
  return isObject ? { ...copy, additionalProperties: false } : copy;
}

const definitions = contract.$defs as unknown as Record<string, Schema>;
let strictDefinitions: Record<string, Schema> | undefined;
/* One entry per definition asked for, so it can't outgrow the contract. */
const checkers = new Map<string, z.ZodType>();

function checker(name: string): z.ZodType {
  let found = checkers.get(name);
  if (!found) {
    strictDefinitions ??= strict(definitions) as Record<string, Schema>;
    const schema = { ...strictDefinitions[name], $defs: strictDefinitions };
    found = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    checkers.set(name, found);
  }
  return found;
}

export function definition(name: string): Schema {
  const found = definitions[name];
  if (!found) throw new Error(`The FES Data contract has no definition called ${name}.`);
  return found;
}

/** Null when `value` fits, else where it first doesn't. */
export function misfit(name: string, value: unknown): string | null {
  const result = checker(name).safeParse(value);
  if (result.success) return null;
  const issue = result.error.issues[0];
  return `${issue?.path.join(".") || "value"}: ${issue?.message ?? "invalid"}`;
}
