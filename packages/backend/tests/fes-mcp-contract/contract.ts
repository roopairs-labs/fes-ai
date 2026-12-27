import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

/* What this repo knows about fes.directory's /mcp/fes: the published contract
   and the exchanges recorded against it (docs/fes). Both come from fes-app,
   which is private, so the tests read these files and never call a server. */

const DOCS = join(import.meta.dir, "../../../../docs/fes");

export type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  not?: JsonSchema;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};

type ContractTool = {
  title: string;
  description: string;
  annotations: Record<string, boolean>;
  input: JsonSchema;
  output: JsonSchema;
};

type Contract = {
  tools: Record<string, ContractTool>;
  $defs: Record<string, JsonSchema>;
};

type RpcRequest = { id?: number; method: string; params: Record<string, unknown> };
type RpcResponse = { id?: number; result: Record<string, unknown> };

export type Exchange = { file: string; request: RpcRequest; response: RpcResponse };

export type RecordedCall = {
  file: string;
  tool: string;
  args: Record<string, unknown>;
  response: RpcResponse;
  result: {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: { type: string; text: string }[];
  };
};

export const contract: Contract = JSON.parse(
  readFileSync(join(DOCS, "fes-mcp-contract.json"), "utf8"),
);

/** The schema with every `$ref` into the contract's `$defs` written out. */
export function inline<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(inline) as T;
  if (!schema || typeof schema !== "object") return schema;
  const { $ref, ...rest } = schema as JsonSchema;
  const own = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, inline(value)]),
  );
  if (!$ref) return own as T;
  const target = contract.$defs[$ref.replace("#/$defs/", "")];
  if (!target) throw new Error(`The contract has no ${$ref}`);
  return { ...inline(target), ...own } as T;
}

/** What the contract says is wrong with a value, one line per problem. */
export function violations(schema: JsonSchema, value: unknown): string[] {
  const parsed = z
    .fromJSONSchema(inline(schema) as Parameters<typeof z.fromJSONSchema>[0])
    .safeParse(value);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

export const exchanges: Exchange[] = readdirSync(join(DOCS, "mcp-transcripts"))
  .filter((file) => /^\d\d-.*\.md$/.test(file))
  .sort()
  .map((file) => {
    const text = readFileSync(join(DOCS, "mcp-transcripts", file), "utf8");
    const [request, response] = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
      ([, json]) => JSON.parse(json),
    );
    return { file, request, response };
  });

export function recorded(method: string): Exchange {
  const found = exchanges.find((exchange) => exchange.request.method === method);
  if (!found) throw new Error(`No recorded ${method} exchange`);
  return found;
}

export const recordedCalls: RecordedCall[] = exchanges
  .filter(({ request }) => request.method === "tools/call")
  .map(({ file, request, response }) => ({
    file,
    tool: request.params.name as string,
    args: request.params.arguments as Record<string, unknown>,
    response,
    result: response.result as RecordedCall["result"],
  }));

/** Every shape a schema allows, one difference at a time: each enum value,
 *  each null, optional fields left out, lists empty and with one item. */
export function variants(schema: JsonSchema): unknown[] {
  const { anyOf, oneOf, not, enum: values, type, ...rest } = inline(schema);
  const either = anyOf ?? oneOf;
  if (either) return either.flatMap(variants);
  if (values) return values;
  if ("const" in rest) return [rest.const];
  if (not) return [];
  return [type].flat().flatMap((one) => {
    switch (one) {
      case "null":
        return [null];
      case "string":
        return ["text"];
      case "integer":
        return [3];
      case "number":
        return [1.5];
      case "boolean":
        return [true, false];
      case "array":
        return [[], ...variants(rest.items ?? {}).map((item) => [item])];
      case "object":
        return objectVariants(rest);
      default:
        throw new Error(`No variants for ${JSON.stringify(schema)}`);
    }
  });
}

function objectVariants({ properties = {}, required = [] }: JsonSchema): unknown[] {
  const options = Object.entries(properties).map(
    ([key, schema]) => [key, variants(schema)] as const,
  );
  const full = Object.fromEntries(options.map(([key, [first]]) => [key, first]));
  const onlyRequired = Object.fromEntries(required.map((key) => [key, full[key]]));
  return [
    full,
    onlyRequired,
    ...options.flatMap(([key, [, ...others]]) =>
      others.map((value) => ({ ...full, [key]: value })),
    ),
  ];
}
