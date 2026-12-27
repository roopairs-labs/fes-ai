import { jsonSchema, tool, type Tool } from "ai";

import { FesDirectoryError, type FesClient } from "./client";
import { FES_TOOLS, type FesPhaseKind, type FesResult, type FesToolName } from "./schemas";
import { readInput, type FesInput, type FieldRule, type InputRules } from "./input";
import { FAR_MILES, nearestFirst } from "./nearestFirst";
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
  /** Nothing was looked up (unusable details, or a city and ZIP that disagree): drop the pending card. */
  | { skipped: true }
);

const CATEGORY: FieldRule = {
  type: "string",
  enum: [
    "service-companies",
    "manufacturers",
    "manufacturer-reps",
    "dealers-and-distributors",
    "parts-suppliers",
    "consultants",
    "associations",
  ],
  description: "Company category.",
};

const ZIP: FieldRule = {
  type: "string",
  pattern: "^\\d{5}$",
  description: "5-digit US ZIP.",
};

const PLACE: FieldRule = {
  type: "string",
  maxLength: 80,
  description:
    'City and state, e.g. "Fresno, CA". When the user gave a city and a ZIP, pass both: a ZIP that is not in that city comes back as a question for the user instead of results.',
};

/* The model gives a plain `zip` (or `place`); the server wants `near`. A
   flat field is the shape every other FES tool already takes, and the
   nested object went missing in the Hobart chat even though the model meant
   to pass it. */
const USER_ZIP: FieldRule = {
  ...ZIP,
  description: "The user's 5-digit US ZIP. Always pass it when they gave one; results come back nearest first.",
};

/** The contract's slug limit (docs/fes/fes-mcp-contract.json). */
export const SLUG_MAX_LENGTH = 200;

const SLUG: FieldRule = {
  type: "string",
  maxLength: SLUG_MAX_LENGTH,
  description: "Company slug from an earlier FES result.",
};

type ToolSpec = { description: string; input: InputRules };

/* Context for the Request service form only, like nearby's equipmentBrand:
   saved on the card, never sent to the directory. */
const EQUIPMENT_HINT: FieldRule = {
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
      "Search FES Directory for food equipment companies by name, type or place. Use it to look up a company the user names, for a kind of company in a city or state, for who is open now, or for a brand within a set number of miles. Otherwise use find_by_brand when they name a brand, and nearby when they give a ZIP. It only finds companies, never a product or part to buy. Results show as cards." + ONE_CALL,
    input: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: 120,
          description:
            "A company's name, or a word or two from its description. Every word has to match, so never pass a product, a part or a whole question.",
        },
        type: CATEGORY,
        brand: { type: "string", maxLength: 80, description: "Brand name or slug." },
        zip: USER_ZIP,
        place: PLACE,
        radiusMiles: { type: "integer", minimum: 5, maximum: 250 },
        openNow: { type: "boolean" },
        equipment: EQUIPMENT_HINT,
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      additionalProperties: false,
    },
  },
  nearby: {
    description:
      "List companies near a ZIP, covered first, then by distance: service companies, or another kind with type. Use when the user gives a ZIP, wants who is close and names no brand. It isn't matched to brands: for one they named, use find_by_brand, and come here only if that finds nobody. Pass the equipment and brand they named." + ONE_CALL,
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
        type: CATEGORY,
        radiusMiles: { type: "integer", minimum: 5, maximum: 250 },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      required: ["zip"],
      additionalProperties: false,
    },
  },
  find_by_brand: {
    description:
      "Find companies tied to one brand: who services it, is listed by it, reps it, sells it or stocks its parts. Use it whenever the user names a brand and wants a company. Each result says why it matched. It has no products, prices or stock. For a repair, use relation services and the user's ZIP, and pass the equipment they named." +
      ` With a ZIP, companies over ${FAR_MILES} miles away show only when nobody is closer, unless relation is reps, sells or parts. If the user wants to look farther, use search_companies with the brand and a radius, or leave out the ZIP.` +
      ONE_CALL,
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
      "Open one company's full profile: locations, hours, contacts, brands, memberships, service areas and sources. Use when the user asks about a specific company. If you only have its name, find the slug with search_companies first.",
    input: {
      type: "object",
      properties: { slug: SLUG },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  check_coverage: {
    description:
      "Check whether one company covers a ZIP or place. Use for \"do they come out to…\" questions. Answers covered, edge, not listed or unknown. For who covers a place, use nearby or search_companies.",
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
      "Look up brands in FES Directory by name, with counts of linked companies. Use to check that a brand is on file, how it's spelled or how many companies are tied to it. It doesn't name them: use find_by_brand or get_brand for that.",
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
      "One brand's page: owner, aliases, servicers (listed by the brand vs. company says), reps by region, parts sources and dealers. Use for who owns a brand, or for everyone tied to it in a state. For who is near the user, use find_by_brand.",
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
      "Compare 2 to 4 companies side by side: types, distance, coverage, phone, hours, brands in common, Listed by, memberships, sources. Use when the user weighs companies against each other. It doesn't compare products or prices.",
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

type Answer = { callId: string; text: string; ok: boolean };

/* One instance serves one turn. A repeat of a lookup that already succeeded
   this turn returns a pointer to the first call instead of a second card
   group. `limit` is left out of the key: the real repeat asked for the same
   brand again with a bigger limit, and the cards already show the answer. A
   failed lookup can be retried, but calls made alongside it share its failure:
   the model hadn't seen it yet, so they are not retries. */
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
  /** Lookup key -> the answer it has or is waiting for. Failures don't stay. */
  const answers = new Map<string, Promise<Answer>>();
  /** ZIP and city -> the question they raise, if any. Asking costs two
   *  geocoder requests, and a turn's lookups tend to share both. */
  const conflicts = new Map<string, Promise<string | null>>();
  const conflictOf = ({ zip, place }: FesInput) => {
    const key = `${zip} ${place}`.toLowerCase();
    const conflict = conflicts.get(key) ?? placeConflictNotice({ zip, place }, geo);
    conflicts.set(key, conflict);
    return conflict;
  };

  const entries = FES_TOOL_NAMES.map((name) => {
    const spec = SPECS[name];
    const kind = FES_TOOLS[name].phase;

    const lookup = async (input: FesInput, callId: string, stop?: AbortSignal): Promise<Answer> => {
      try {
        const output = oneLine(await client.call(name, serverArgs(name, input), stop));
        const result = brandFirst(nearestFirst({ tool: name, input, output } as FesResult));
        await onPhase({ kind, toolCallId: callId, result });
        return { callId, text: summarizeForModel(result), ok: true };
      } catch (error) {
        const failure =
          error instanceof FesDirectoryError
            ? error
            : new FesDirectoryError("server", "Something went wrong reading FES Directory.");
        await onPhase({ kind, toolCallId: callId, error: failure.message });
        return { callId, text: errorForModel(name, failure), ok: false };
      }
    };

    const skip = async (toolCallId: string, why: string) => {
      await onPhase({ kind, toolCallId, skipped: true });
      return noticeForModel(name, why);
    };

    const fesTool = tool({
      description: spec.description,
      inputSchema: jsonSchema<unknown>(spec.input),
      execute: async (raw, { toolCallId, abortSignal }) => {
        const read = readInput(spec.input, raw);
        if (!read.ok) {
          return skip(
            toolCallId,
            `Nothing was searched: ${read.problem} Fix the call, or ask the user if only they can say.`,
          );
        }
        const { input } = read;
        const conflict = await conflictOf(input);
        if (conflict) return skip(toolCallId, conflict);

        const key = lookupKey(name, input);
        const twin = answers.get(key);
        if (twin) {
          const first = await twin;
          await onPhase({ kind, toolCallId, duplicateOf: first.callId });
          return first.ok ? duplicateForModel(name, first.callId) : first.text;
        }
        /* No await between the check above and this claim when the key is
           new, so a parallel twin finds it and waits for our answer. */
        const run = lookup(input, toolCallId, abortSignal);
        answers.set(key, run);
        const { ok, text } = await run;
        if (!ok) answers.delete(key);
        return text;
      },
    });
    return [name, fesTool] as const;
  });
  return Object.fromEntries(entries) as Record<FesToolName, Tool>;
}

const MAX_LIMIT = 25;

/** The model's flat zip/place becomes the server's `near`. */
function serverArgs(name: FesToolName, input: FesInput): Record<string, unknown> {
  /* Equipment and its brand are form context (EQUIPMENT_HINT), never directory arguments. */
  const { equipment: _equipment, equipmentBrand: _equipmentBrand, ...asked } = input;
  const { zip, place, ...rest } = asked;
  /* Place only checks the ZIP. */
  if (name === "nearby") return { ...rest, zip };
  if (name === "search_companies" && (zip || place)) {
    return { ...rest, near: zip ? { zip } : { place } };
  }
  /* find_by_brand takes a ZIP or a state: a city fails the whole lookup, and
     readInput has filled in its state. It ranks issuer-listed companies ahead
     of distance and cuts at limit, so take the most it gives and keep the
     closest ourselves. */
  if (name === "find_by_brand" && (zip || place)) {
    return { ...rest, ...(zip ? { near: { zip } } : {}), limit: MAX_LIMIT };
  }
  /* check_coverage takes zip and place as they are (see its spec above). */
  return asked;
}

/** Directory text stays on one line. */
function oneLine<T>(answer: T): T {
  return JSON.parse(JSON.stringify(answer), (_field, value) =>
    typeof value === "string" ? value.replace(/\s+/g, " ") : value,
  );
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

/** What the directory assumes for a field left out (docs/fes/fes-mcp-contract.json). */
const DIRECTORY_DEFAULTS: Partial<Record<FesToolName, FesInput>> = {
  search_companies: { radiusMiles: 50 },
  nearby: { type: "service-companies", radiusMiles: 50 },
};

/** Calls with one key are the same lookup. Where the ZIP is searched, the city
 *  beside it doesn't ask anything new. */
function lookupKey(name: FesToolName, input: FesInput): string {
  const { limit: _limit, place, ...rest } = { ...DIRECTORY_DEFAULTS[name], ...input };
  const asked = rest.zip && name !== "check_coverage" ? rest : { ...rest, place };
  return `${name}:${stableJson(asked).toLowerCase()}`;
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
