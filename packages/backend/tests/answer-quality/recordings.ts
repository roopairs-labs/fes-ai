import { createFesClient, type FesClient } from "../../convex/fes/client";
import type { FesToolName, FesToolOutput } from "../../convex/fes/schemas";
import { contract, recordedCalls, violations } from "../fes-mcp-contract/contract";

/* FES Directory, played back from docs/fes/mcp-transcripts. It answers a
   lookup only when a recording holds the answer, and it refuses a request the
   published contract refuses, so a lookup fails here when it would fail live.
   No request leaves the process. */

type Args = Record<string, unknown>;

export type DirectoryRequest = {
  tool: string;
  args: Args;
  /** Why the contract refuses this request, or null when it is valid. */
  refused: string | null;
  /** Whether a recording holds the answer. */
  answered: boolean;
};

function contractIssue(tool: string, args: Args): string | null {
  const input = contract.tools[tool]?.input;
  if (!input) return `no tool named ${tool}`;
  return violations(input, args).join("; ") || null;
}

/* ---- Finding the recorded answer ------------------------------------ */

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);
const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
const capped = <T>(rows: T[], limit: unknown) => (typeof limit === "number" ? rows.slice(0, limit) : rows);

const EVIDENCE_OF: Record<string, RegExp> = {
  services: /^(?:company says it services|listed by)/i,
  listed_by: /^listed by/i,
  reps: /^(?:mafsi rep list|company says it represents)/i,
  parts: /^company says it stocks/i,
  sells: /^company says it sells/i,
};

/* A recording also answers a narrower ask: fewer rows, a smaller radius or
   one relation. Anything the recording can't settle returns null. */
const NARROW: { [T in FesToolName]: (asked: Args, held: Args, answer: FesToolOutput<T>) => unknown } = {
  nearby(asked, held, answer) {
    const { zip, type = "service-companies", radiusMiles = 50, limit } = asked;
    if (zip !== held.zip || type !== "service-companies" || Number(radiusMiles) > 50) return null;
    return { ...answer, results: capped(answer.results.filter((row) => (row.miles ?? 0) <= Number(radiusMiles)), limit) };
  },
  find_by_brand(asked, held, answer) {
    const { brand, relation, near, limit, ...rest } = asked;
    if (lower(brand) !== lower(held.brand) || !same(near, held.near) || Object.keys(rest).length > 0) return null;
    const label = relation === undefined ? null : EVIDENCE_OF[String(relation)];
    const rows = answer.results.filter((row) => !label || row.evidence.some((evidence) => label.test(evidence.label)));
    return { ...answer, results: capped(rows, limit) };
  },
  search_companies(asked, held, answer) {
    const { limit, ...rest } = asked;
    const { limit: heldLimit, ...heldRest } = held;
    if (!same(rest, heldRest) || Number(limit ?? 10) > Number(heldLimit)) return null;
    return { ...answer, results: capped(answer.results, limit) };
  },
  list_brands(asked, held, answer) {
    const wanted = lower(asked.query);
    const isHeld = wanted.includes(lower(held.query)) && !answer.hasMore;
    return isHeld ? { ...answer, brands: answer.brands.filter((brand) => lower(brand.name).includes(wanted)) } : null;
  },
  get_company: (asked, held, answer) => (same(asked, held) ? answer : null),
  check_coverage: (asked, held, answer) => (same(asked, held) ? answer : null),
  get_brand: (asked, held, answer) => (same(asked, held) ? answer : null),
  compare_companies: (asked, held, answer) => (same(asked, held) ? answer : null),
};

function recordedAnswer(tool: string, args: Args): unknown {
  for (const { tool: name, args: held, result } of recordedCalls) {
    if (name !== tool || !result.structuredContent) continue;
    const narrow = NARROW[name as FesToolName] as (asked: Args, held: Args, answer: unknown) => unknown;
    const answer = narrow(args, held, result.structuredContent);
    if (answer) return answer;
  }
  return null;
}

/** FES Directory's address in a recorded run. */
export const DIRECTORY_URL = "https://directory.recorded/mcp/fes";

/** The recordings behind a fetch, the real MCP client over it, and every request it was sent. */
export function recordedDirectory(): { fetch: typeof fetch; client: FesClient; requests: DirectoryRequest[] } {
  const requests: DirectoryRequest[] = [];
  const serve = (async (_url: unknown, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id ?? null, result });
    if (message.method !== "tools/call") return reply({});
    const { name, arguments: args } = message.params as { name: string; arguments: Args };
    const refused = contractIssue(name, args);
    const answer = refused ? null : recordedAnswer(name, args);
    requests.push({ tool: name, args, refused, answered: answer !== null });
    return reply(answer ? { content: [], structuredContent: answer } : { content: [], isError: true });
  }) as typeof fetch;
  return { fetch: serve, client: createFesClient({ url: DIRECTORY_URL, fetch: serve }), requests };
}
