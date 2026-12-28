import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { createFesClient } from "../../convex/fes/client";
import type { CompanyCard, CoverageState, FesResult, FesToolName } from "../../convex/fes/schemas";
import { createFesTools, type FesPhaseWrite } from "../../convex/fes/tools";

/* FES Directory as the chat tools see it, with no network: the real client
   over a fetch double that answers each tool with the exchange recorded for it
   (docs/fes/mcp-transcripts). Every request is held to the published input
   contract (docs/fes/fes-mcp-contract.json) first, and arguments off that
   contract get JSON-RPC's invalid-params error. */

const DOCS = join(import.meta.dir, "../../../../docs/fes");

type JsonObject = Record<string, unknown>;
type RecordedResult = { structuredContent?: JsonObject; isError?: boolean };

const { $defs } = JSON.parse(readFileSync(join(DOCS, "fes-mcp-contract.json"), "utf8")) as {
  $defs: Record<string, { enum?: string[]; properties?: Record<string, { default?: unknown }> }>;
};

/** The categories the directory accepts as `type`. */
export const CONTRACT_CATEGORIES = $defs.CategorySlug.enum ?? [];

/** What the directory assumes for a field the caller leaves out. */
export function contractDefaults(tool: FesToolName): JsonObject {
  const fields = Object.entries($defs[`${tool}_input`].properties ?? {});
  return Object.fromEntries(
    fields.flatMap(([field, rule]) => (rule.default === undefined ? [] : [[field, rule.default]])),
  );
}

function onContract(tool: string, args: JsonObject): boolean {
  return z.fromJSONSchema({ ...$defs[`${tool}_input`], $defs } as never).safeParse(args).success;
}

const RECORDED = new Map(
  readdirSync(join(DOCS, "mcp-transcripts"))
    .filter((file) => /^\d\d-.*\.md$/.test(file))
    .flatMap((file): [string, RecordedResult][] => {
      const text = readFileSync(join(DOCS, "mcp-transcripts", file), "utf8");
      const blocks = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((block) => JSON.parse(block[1]));
      const [request, response] = [blocks[0], blocks.at(-1)];
      return request.method === "tools/call" && !response.result.isError
        ? [[request.params.name, response.result]]
        : [];
    }),
);

/** How the recorded evidence words each relation. The matches add up to the
 *  counts in 07-list_brands.md. */
const SAYS: Record<string, RegExp> = {
  services: /^Company says it services/,
  listed_by: /^Listed by/,
  reps: /^(MAFSI rep list|Company says it represents)/,
  parts: /^Company says it stocks/,
  sells: /^Company says it sells/,
};

/** What differs from the recording. */
type Changes = {
  /** Adds that many made-up companies on the brand's own list. */
  listedInTexas?: number;
  /** Moves every company that many miles farther away. */
  milesFarther?: number;
  /** Gives these companies, by slug, a confirmed service area. */
  confirmedArea?: Record<string, CoverageState>;
  /** Puts these companies, by slug, on other brands' lists. */
  listedBy?: Record<string, string[]>;
  /** Adds one more note from the directory. */
  note?: string;
};

/** A brand lookup also follows the directory's documented query
 *  (docs/fes/research/sql/q2_brand.sql): only companies in `state` with that
 *  `relation`, the ones the brand lists first, cut at `limit`. It was recorded
 *  near a ZIP; asked without one, there is no distance or coverage to give. */
function answer(
  tool: string,
  args: JsonObject,
  { listedInTexas = 0, milesFarther = 0, confirmedArea = {}, listedBy = {}, note }: Changes,
): RecordedResult {
  const recorded = RECORDED.get(tool);
  if (!recorded?.structuredContent) throw new Error(`No recorded exchange for ${tool}`);
  if (tool === "nearby") return byDistance(recorded.structuredContent, args, note);
  if (tool !== "find_by_brand") return recorded;
  const cards = recorded.structuredContent.results as CompanyCard[];
  const listed = Array.from({ length: listedInTexas }, (_, i) => ({
    ...cards[0],
    slug: `listed-in-texas-${i + 1}`,
    name: `Listed in Texas ${i + 1}`,
    place: "Dallas, TX",
    miles: 1470,
    evidence: cards[0].evidence?.map((one) => ({ ...one, label: "Listed by Hobart" })),
  }));
  const matches = [...listed, ...cards].filter(
    ({ place, evidence }) =>
      (!args.state || place?.endsWith(`, ${args.state}`)) &&
      (!args.relation || evidence?.some(({ label }) => SAYS[String(args.relation)].test(label))),
  );
  const results = matches.slice(0, Number(args.limit ?? 25)).map(({ coverage, miles, ...card }) => {
    if (!args.near) return { ...card, miles: null };
    const state = confirmedArea[card.slug];
    return {
      ...card,
      listedBy: listedBy[card.slug] ?? card.listedBy,
      miles: miles === null ? null : miles + milesFarther,
      coverage: state ? { ...coverage, state, reason: "Serves Alameda County, CA", via: "county" } : coverage,
    };
  });
  const notes = [...(recorded.structuredContent.notes as string[]), ...(note ? [note] : [])];
  return {
    structuredContent: { ...recorded.structuredContent, results, notes, hasMore: matches.length > results.length },
  };
}

/** Cut at `limit`, with the rest counted in the live directory's words. */
function byDistance(recorded: JsonObject, args: JsonObject, note?: string): RecordedResult {
  const { limit, radiusMiles } = { ...contractDefaults("nearby"), ...args };
  const found = recorded.results as CompanyCard[];
  const results = found.slice(0, Number(limit));
  const left = found.length - results.length;
  const notes = [
    ...(recorded.notes as string[]),
    ...(left > 0 ? [`${left} more within ${radiusMiles} mi; raise limit to see them.`] : []),
    ...(note ? [note] : []),
  ];
  return { structuredContent: { ...recorded, results, notes } };
}

/** One turn's tools over the recorded directory. `failures` turns that many
 *  lookups away with HTTP 429 before it recovers, and `failedSaves` that many
 *  saves to the message. */
export function recordedDirectory({
  failures = 0,
  failedSaves = 0,
  geo,
  ...changes
}: Changes & { failures?: number; failedSaves?: number; geo?: typeof fetch } = {}) {
  const requests: { tool: string; args: JsonObject }[] = [];
  const writes: FesPhaseWrite[] = [];
  let failuresLeft = failures;
  let failedSavesLeft = failedSaves;

  const fetchDouble = (async (_url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === "initialize") return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    if (method !== "tools/call") return new Response(null, { status: 202 });
    requests.push({ tool: params.name, args: params.arguments });
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      return new Response(null, { status: 429 });
    }
    return Response.json(
      onContract(params.name, params.arguments)
        ? { jsonrpc: "2.0", id: 2, result: answer(params.name, params.arguments, changes) }
        : { jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Invalid params" } },
    );
  }) as typeof fetch;

  const tools = createFesTools({
    client: createFesClient({ url: "https://directory.example.invalid/mcp/fes", fetch: fetchDouble }),
    onPhase: async (write) => {
      if (failedSavesLeft > 0) {
        failedSavesLeft -= 1;
        throw new Error("The save didn't go through.");
      }
      writes.push(write);
    },
    geo: { fetch: geo ?? ((async () => Response.json({ results: [] })) as unknown as typeof fetch) },
  });

  let calls = 0;
  return {
    tools,
    requests,
    /** Calls a tool with the arguments exactly as a model wrote them. */
    run: async (tool: FesToolName, input: unknown) =>
      String(await tools[tool].execute!(input as never, { toolCallId: `call-${++calls}`, messages: [] } as never)),
    /** What stays on the message: result cards and error notices. A duplicate
     *  or skipped call takes its pending card away. */
    onScreen: () =>
      writes.flatMap<FesResult | { error: string }>((write) =>
        "result" in write ? [write.result] : "error" in write ? [{ error: write.error }] : [],
      ),
  };
}

export type OnScreen = ReturnType<ReturnType<typeof recordedDirectory>["onScreen"]>[number];

/** The company cards of a saved result, in the order the user sees them. */
export function cardsOf(shown: OnScreen | undefined): CompanyCard[] {
  if (!shown || !("output" in shown) || !("results" in shown.output)) {
    throw new Error(`No company cards on screen: ${JSON.stringify(shown)}`);
  }
  return shown.output.results;
}
