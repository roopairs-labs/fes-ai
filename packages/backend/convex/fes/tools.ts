import { jsonSchema, tool, type Tool } from "ai";

import { FesDirectoryError, type FesClient } from "./client";
import {
  FES_TOOLS,
  type FesPhaseKind,
  type FesResult,
  type FesToolName,
  type FesToolOutput,
} from "./schemas";
import { askedBrand, rankForBrand } from "./provenance";
import { placeConflictNotice, type PlaceGeoDeps } from "./placeCheck";
import { duplicateForModel, errorForModel, noticeForModel, summarizeForModel } from "./summary";

/* The 8 native FES Directory tools. Always on and unmetered: they read public
   directory records through the typed client, save the parsed result onto the
   message as a phase (the cards render from it), and hand the model a compact
   digest. The model never types numbers, hours or labels into the UI. */

export type FesPhaseWrite = { kind: FesPhaseKind; toolCallId: string } & (
  | { result: FesResult }
  | { error: string }
  /** A repeat of an earlier lookup this turn: drop this call's pending card. */
  | { duplicateOf: string }
  /** Nothing was looked up (the city and ZIP disagree): drop the pending card. */
  | { skipped: true }
);

type JsonSchema = Record<string, unknown>;

const CATEGORY_HINT =
  "Category slug, e.g. service-companies, manufacturers, manufacturer-reps, dealers-distributors, parts-suppliers, consultants, associations.";

const ZIP: JsonSchema = {
  type: "string",
  pattern: "^\\d{5}$",
  description: "5-digit US ZIP.",
};

const PLACE: JsonSchema = {
  type: "string",
  maxLength: 80,
  description:
    'City and state, e.g. "Fresno, CA". When the user gave a city and a ZIP, pass both: a ZIP that is not in that city comes back as a question for the user instead of results.',
};

/* The model gives a plain `zip` (or `place`); the server wants `near`. A
   flat field is the shape every other FES tool already takes, and the
   nested object went missing in the Hobart chat even though the model meant
   to pass it. */
const USER_ZIP: JsonSchema = {
  ...ZIP,
  description: "The user's 5-digit US ZIP. Always pass it when they gave one; results come back nearest first.",
};

/** The contract's slug limit (docs/fes/fes-mcp-contract.json). */
export const SLUG_MAX_LENGTH = 200;

const SLUG: JsonSchema = {
  type: "string",
  maxLength: SLUG_MAX_LENGTH,
  description: "Company slug from an earlier FES result.",
};

type ToolSpec = { description: string; input: JsonSchema };

/* Context for the Request service form only, like nearby's equipmentBrand:
   saved on the card, never sent to the directory. */
const EQUIPMENT_HINT = {
  type: "string",
  maxLength: 80,
  description:
    "The kind of equipment the user named for this job (for example dishwasher, walk-in cooler, ice machine), to prefill the service request. Does not filter results.",
};

const ONE_CALL =
  " One call answers the question: pass every detail you have and the limit you need (up to 25). Repeating the same lookup in a turn adds nothing.";

const SPECS: Record<FesToolName, ToolSpec> = {
  search_companies: {
    description:
      "Search FES Directory for food equipment companies (service companies, manufacturers, reps, dealers, parts suppliers) by text, type, brand, ZIP or place. Use for most \"find me a…\" questions. Results show as cards." + ONE_CALL,
    input: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 120 },
        type: { type: "string", description: CATEGORY_HINT },
        brand: { type: "string", maxLength: 80, description: "Brand name or slug." },
        zip: USER_ZIP,
        place: PLACE,
        radiusMiles: { type: "integer", minimum: 5, maximum: 250 },
        openNow: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      additionalProperties: false,
    },
  },
  nearby: {
    description:
      "List companies near a ZIP, covered first, then by distance. Use when the user gives a ZIP and wants who is close (defaults to service companies). Pass the equipment and brand the user named." + ONE_CALL,
    input: {
      type: "object",
      properties: {
        zip: ZIP,
        place: PLACE,
        equipmentBrand: {
          type: "string",
          maxLength: 80,
          description:
            "The equipment brand the user named for this job (pass it whenever they name one), to prefill the service request. This does not filter results or confirm brand service. Use find_by_brand for brand matches.",
        },
        equipment: EQUIPMENT_HINT,
        type: { type: "string", description: CATEGORY_HINT },
        radiusMiles: { type: "integer", minimum: 5, maximum: 250 },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      required: ["zip"],
      additionalProperties: false,
    },
  },
  find_by_brand: {
    description:
      "Find companies tied to one brand: who services it, is listed by it, reps it, sells it or stocks its parts. Each result says why it matched. For a repair, use relation services and the user's ZIP, and pass the equipment they named." + ONE_CALL,
    input: {
      type: "object",
      properties: {
        brand: { type: "string", maxLength: 80 },
        relation: {
          type: "string",
          enum: ["services", "listed_by", "reps", "parts", "sells"],
        },
        equipment: EQUIPMENT_HINT,
        state: { type: "string", pattern: "^[A-Z]{2}$", description: "Two-letter state." },
        zip: USER_ZIP,
        place: PLACE,
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      required: ["brand"],
      additionalProperties: false,
    },
  },
  get_company: {
    description:
      "Open one company's full profile: locations, hours, contacts, brands, memberships, service areas and sources. Use when the user asks about a specific company. Opens the profile panel.",
    input: {
      type: "object",
      properties: { slug: SLUG },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  check_coverage: {
    description:
      "Check whether one company covers a ZIP or place. Use for \"do they come out to…\" questions. Answers covered, edge, not listed or unknown.",
    input: {
      type: "object",
      properties: {
        slug: SLUG,
        zip: ZIP,
        place: { type: "string", maxLength: 80 },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  list_brands: {
    description:
      "Look up brands in FES Directory by name, with counts of linked companies. Use to resolve a brand name or browse brands.",
    input: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 80 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  get_brand: {
    description:
      "One brand's page: owner, aliases, servicers (listed by the brand vs. company says), reps by region, parts sources and dealers.",
    input: {
      type: "object",
      properties: {
        slug: { type: "string", maxLength: SLUG_MAX_LENGTH, description: "Brand slug." },
        state: { type: "string", pattern: "^[A-Z]{2}$" },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  compare_companies: {
    description:
      "Compare 2 to 4 companies side by side: types, distance, coverage, phone, hours, brands in common, Listed by, memberships, sources.",
    input: {
      type: "object",
      properties: {
        slugs: { type: "array", items: SLUG, minItems: 2, maxItems: 4 },
        zip: ZIP,
      },
      required: ["slugs"],
      additionalProperties: false,
    },
  },
};

export const FES_TOOL_NAMES = Object.keys(SPECS) as FesToolName[];

/* One instance serves one turn. A repeat of a lookup that already succeeded
   this turn returns a pointer to the first call instead of a second card
   group. `limit` is left out of the key: the real repeat asked for the same
   brand again with a bigger limit, and the cards already show the answer. A
   failed lookup can be retried. */
export function createFesTools({
  client,
  onPhase,
  geo = {},
}: {
  client: FesClient;
  onPhase: (write: FesPhaseWrite) => Promise<void>;
  /** Geocoder for the city-vs-ZIP check (placeCheck.ts); tests inject one. */
  geo?: PlaceGeoDeps;
}): Record<FesToolName, Tool> {
  /** Lookup key -> the toolCallId that answered it, or null if it failed. */
  const answered = new Map<string, Promise<string | null>>();

  const entries = FES_TOOL_NAMES.map((name) => {
    const spec = SPECS[name];
    const kind = FES_TOOLS[name].phase;

    const lookup = async (
      input: Record<string, unknown>,
      toolCallId: string,
    ): Promise<{ text: string; ok: boolean }> => {
      try {
        const output = await client.call(name, serverArgs(name, input));
        const result = brandFirst({
          tool: name,
          input,
          output: nearestFirst(name, input, output),
        } as FesResult);
        await onPhase({ kind, toolCallId, result });
        return { text: summarizeForModel(result), ok: true };
      } catch (error) {
        const message =
          error instanceof FesDirectoryError
            ? error.message
            : "Something went wrong reading FES Directory.";
        await onPhase({ kind, toolCallId, error: message });
        return { text: errorForModel(name, message), ok: false };
      }
    };

    const fesTool = tool({
      description: spec.description,
      inputSchema: jsonSchema<Record<string, unknown>>(spec.input),
      execute: async (input, { toolCallId }) => {
        const conflict = await placeConflictNotice(input, geo);
        if (conflict) {
          await onPhase({ kind, toolCallId, skipped: true });
          return noticeForModel(name, conflict);
        }
        const key = lookupKey(name, input);
        const pending = answered.get(key);
        const earlier = pending ? await pending : null;
        if (earlier) {
          await onPhase({ kind, toolCallId, duplicateOf: earlier });
          return duplicateForModel(name, earlier);
        }
        /* No await between the check above and this claim when the key is
           new, so a parallel twin finds it and waits for our answer. */
        const run = lookup(input, toolCallId);
        answered.set(key, run.then(({ ok }) => (ok ? toolCallId : null)));
        return (await run).text;
      },
    });
    return [name, fesTool] as const;
  });
  return Object.fromEntries(entries) as Record<FesToolName, Tool>;
}

const NEAR_TOOLS: ReadonlySet<FesToolName> = new Set([
  "search_companies",
  "find_by_brand",
]);
const MAX_LIMIT = 25;

/** The model's flat zip/place becomes the server's `near`. */
function serverArgs(
  name: FesToolName,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (name === "nearby") {
    /* Place checks the ZIP. Equipment brand stays on the saved card for the form. */
    const { place: _place, equipmentBrand: _equipmentBrand, equipment: _equipment, ...rest } = input;
    return rest;
  }
  /* check_coverage takes zip and place as they are (see its spec above). */
  if (!NEAR_TOOLS.has(name)) return input;
  /* Equipment is form context (EQUIPMENT_HINT), never a directory argument. */
  const { zip, place, equipment: _equipment, ...rest } = input;
  const near =
    typeof zip === "string"
      ? { zip }
      : typeof place === "string"
        ? { place }
        : null;
  if (!near) return rest;
  /* find_by_brand ranks issuer-listed companies ahead of distance and cuts
     at limit, so take the most it gives and keep the nearest ourselves. */
  return name === "find_by_brand"
    ? { ...rest, near, limit: MAX_LIMIT }
    : { ...rest, near };
}

/** With a ZIP, brand results show nearest first, then those with no distance. */
function nearestFirst<T extends FesToolName>(
  name: T,
  input: Record<string, unknown>,
  output: FesToolOutput<T>,
): FesToolOutput<T> {
  if (name !== "find_by_brand" || typeof input.zip !== "string") return output;
  const brand = output as FesToolOutput<"find_by_brand">;
  const limit = typeof input.limit === "number" ? input.limit : MAX_LIMIT;
  const sorted = [...brand.results].sort(
    (a, b) => (a.miles ?? Infinity) - (b.miles ?? Infinity),
  );
  return {
    ...brand,
    results: sorted.slice(0, limit),
    hasMore: brand.hasMore || sorted.length > limit,
  } as FesToolOutput<T>;
}

/** Companies listed only by other brands go after the asked brand's (provenance.ts). */
function brandFirst(result: FesResult): FesResult {
  if (result.tool !== "find_by_brand" && result.tool !== "search_companies") return result;
  const brand = askedBrand(result);
  if (!brand) return result;
  return {
    ...result,
    output: { ...result.output, results: rankForBrand(result.output.results, brand) },
  } as FesResult;
}

function lookupKey(name: FesToolName, input: Record<string, unknown>): string {
  const { limit: _limit, ...rest } = input;
  return `${name}:${stableJson(rest)}`;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
