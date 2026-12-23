import { jsonSchema, tool, type Tool } from "ai";

import { FesDirectoryError, type FesClient } from "./client";
import {
  FES_TOOLS,
  type FesPhaseKind,
  type FesResult,
  type FesToolName,
} from "./schemas";
import { errorForModel, summarizeForModel } from "./summary";

/* The 8 native FES Directory tools. Always on and unmetered: they read public
   directory records through the typed client, save the parsed result onto the
   message as a phase (the cards render from it), and hand the model a compact
   digest. The model never types numbers, hours or labels into the UI. */

export type FesPhaseWrite = { kind: FesPhaseKind; toolCallId: string } & (
  | { result: FesResult }
  | { error: string }
);

type JsonSchema = Record<string, unknown>;

const CATEGORY_HINT =
  "Category slug, e.g. service-companies, manufacturers, manufacturer-reps, dealers-distributors, parts-suppliers, consultants, associations.";

const ZIP: JsonSchema = {
  type: "string",
  pattern: "^\\d{5}$",
  description: "5-digit US ZIP.",
};

const NEAR: JsonSchema = {
  type: "object",
  description: "Where to search from. Give exactly one of zip, place, or lat+lng.",
  properties: {
    zip: ZIP,
    place: { type: "string", maxLength: 80, description: 'e.g. "Fresno, CA".' },
    lat: { type: "number" },
    lng: { type: "number" },
  },
  additionalProperties: false,
};

/** The contract's slug limit (docs/fes/fes-mcp-contract.json). */
export const SLUG_MAX_LENGTH = 200;

const SLUG: JsonSchema = {
  type: "string",
  maxLength: SLUG_MAX_LENGTH,
  description: "Company slug from an earlier FES result.",
};

type ToolSpec = { description: string; input: JsonSchema };

const SPECS: Record<FesToolName, ToolSpec> = {
  search_companies: {
    description:
      "Search FES Directory for food equipment companies (service companies, manufacturers, reps, dealers, parts suppliers) by text, type, brand or place. Use for most \"find me a…\" questions. Results show as cards.",
    input: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 120 },
        type: { type: "string", description: CATEGORY_HINT },
        brand: { type: "string", maxLength: 80, description: "Brand name or slug." },
        near: NEAR,
        radiusMiles: { type: "integer", minimum: 5, maximum: 250 },
        openNow: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      additionalProperties: false,
    },
  },
  nearby: {
    description:
      "List companies near a ZIP, covered first, then by distance. Use when the user gives a ZIP and wants who is close (defaults to service companies).",
    input: {
      type: "object",
      properties: {
        zip: ZIP,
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
      "Find companies tied to one brand: who services it, is listed by it, reps it, sells it or stocks its parts. Each result says why it matched.",
    input: {
      type: "object",
      properties: {
        brand: { type: "string", maxLength: 80 },
        relation: {
          type: "string",
          enum: ["services", "listed_by", "reps", "parts", "sells"],
        },
        state: { type: "string", pattern: "^[A-Z]{2}$", description: "Two-letter state." },
        near: {
          type: "object",
          properties: { zip: ZIP },
          required: ["zip"],
          additionalProperties: false,
        },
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

export function createFesTools({
  client,
  onPhase,
}: {
  client: FesClient;
  onPhase: (write: FesPhaseWrite) => Promise<void>;
}): Record<FesToolName, Tool> {
  const entries = FES_TOOL_NAMES.map((name) => {
    const spec = SPECS[name];
    const kind = FES_TOOLS[name].phase;
    const fesTool = tool({
      description: spec.description,
      inputSchema: jsonSchema<Record<string, unknown>>(spec.input),
      execute: async (input, { toolCallId }) => {
        try {
          const output = await client.call(name, input);
          const result = { tool: name, input, output } as FesResult;
          await onPhase({ kind, toolCallId, result });
          return summarizeForModel(result);
        } catch (error) {
          const message =
            error instanceof FesDirectoryError
              ? error.message
              : "Something went wrong reading FES Directory.";
          await onPhase({ kind, toolCallId, error: message });
          return errorForModel(name, message);
        }
      },
    });
    return [name, fesTool] as const;
  });
  return Object.fromEntries(entries) as Record<FesToolName, Tool>;
}
