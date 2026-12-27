import type { McpToolDef } from "./mcp";

/* What the model reads about a connected server's tools. A short list comes
   with every tool's inputs. A longer one names the tools that don't fit, and a
   very long one counts the rest. The model finds those with a search. */

export const MCP_LIST_TOOLS_NAME = "mcp_list_tools";
export const MCP_CALL_TOOL_NAME = "mcp_call_tool";

/** Most tools one listing shows with their inputs. */
export const MAX_MCP_TOOLS = 40;
/** The longest answer `mcp_list_tools` gives. */
const MAX_LISTING_CHARS = 16_000;
/** Tool descriptions are prompt context; keep them useful, not sprawling. */
const MAX_TOOL_DESCRIPTION_CHARS = 480;
/** The same, for a tool a long listing only names. */
const MAX_NAMED_TOOL_DESCRIPTION_CHARS = 80;
/** Past this, tools that are only named lose their descriptions too. */
const MAX_DESCRIBED_NAMES_CHARS = 8_000;
/** Past this, tools aren't named either, only counted. */
const MAX_NAMES_CHARS = 16_000;
/** Room for the sentence above the names. */
const NAMES_NOTE_CHARS = 200;
const MAX_SCHEMA_DESCRIPTION_CHARS = 240;
/** The most of one search that counts. */
const MAX_SEARCH_CHARS = 200;

function compactDescription(value: string, maxLength: number) {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function compactSchemaDescriptions(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) compactSchemaDescriptions(item);
    return;
  }
  if (!node || typeof node !== "object") return;

  const obj = node as Record<string, unknown>;
  if (typeof obj.description === "string") {
    obj.description = compactDescription(
      obj.description,
      MAX_SCHEMA_DESCRIPTION_CHARS,
    );
  }
  for (const value of Object.values(obj)) {
    compactSchemaDescriptions(value);
  }
}

/**
 * One tool as a compact JSON line — shared by mcp_list_tools results and the
 * prompt preload for @mentioned integrations, so the model sees the same shape
 * either way. Schemas are shown as text, but they're still prompt context —
 * keep their embedded descriptions compact. Mutating a cached listing is fine:
 * compaction is idempotent and per-turn.
 */
function formatToolLine(def: McpToolDef): string {
  if (def.inputSchema) compactSchemaDescriptions(def.inputSchema);
  return JSON.stringify({
    name: def.name,
    ...(def.description
      ? {
          description: compactDescription(
            def.description,
            MAX_TOOL_DESCRIPTION_CHARS,
          ),
        }
      : {}),
    ...(def.inputSchema ? { inputSchema: def.inputSchema } : {}),
  });
}

const textLength = (lines: string[]) =>
  lines.reduce((total, line) => total + line.length + 1, 0);

/** The first lines that fit, each one whole. */
function linesWithin(lines: string[], maxChars: number): string[] {
  let used = 0;
  const end = lines.findIndex((line) => (used += line.length + 1) > maxChars);
  return end === -1 ? lines : lines.slice(0, end);
}

/** Tools without their inputs, for the part of a listing that has no room. */
function nameToolLines(defs: McpToolDef[]): string[] {
  const described = defs.map(({ name, description }) =>
    JSON.stringify({
      name,
      ...(description
        ? { description: compactDescription(description, MAX_NAMED_TOOL_DESCRIPTION_CHARS) }
        : {}),
    }),
  );
  return textLength(described) <= MAX_DESCRIBED_NAMES_CHARS
    ? described
    : defs.map(({ name }) => JSON.stringify({ name }));
}

/**
 * Tools within `maxChars`, in the order given. The first ones come with their
 * inputs, for as long as the names of all the others still fit. When even the
 * names don't fit, the rest are counted, and the model can search for them.
 */
export function listingLines(
  defs: McpToolDef[],
  maxChars: number,
  fewestInFull = 0,
): string[] {
  const full = defs.slice(0, MAX_MCP_TOOLS).map(formatToolLine);
  const named = nameToolLines(defs);
  const listing = (shown: number, names: string[]) => {
    const counted = defs.length - shown - names.length;
    return [
      ...full.slice(0, shown),
      ...(names.length
        ? [
            `${names.length} ${shown > 0 ? "more " : ""}by name only. Before running one, call ${MCP_LIST_TOOLS_NAME} with its name in \`tools\` to see its inputs:`,
            ...names,
          ]
        : []),
      ...(counted
        ? [
            `${counted} more not listed here. To find one, call ${MCP_LIST_TOOLS_NAME} with words for it in \`search\`.`,
          ]
        : []),
    ];
  };

  let shown = full.length;
  while (shown > fewestInFull && textLength(listing(shown, named.slice(shown))) > maxChars) shown -= 1;
  const rest = named.slice(shown);
  if (textLength(listing(shown, rest)) <= maxChars && textLength(rest) <= MAX_NAMES_CHARS) {
    return listing(shown, rest);
  }
  const room = maxChars - textLength(listing(shown, [])) - NAMES_NOTE_CHARS;
  return listing(shown, linesWithin(rest, Math.min(room, MAX_NAMES_CHARS)));
}

/** Text as words to compare: "listWorkOrders" and "a work order" share two. */
const searchWords = (text: string) =>
  text
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1)
    .map((word) => word.replace(/ies$/, "y").replace(/s$/, ""));

/** A longer word also matches by how it starts, as "work" does "workorder".
 *  Without their last "s", "batches" is "batche" and "statuses" is "statuse".
 *  Only some endings take that "e", or "note" would find every "not". */
const hasWord = (words: string[], wanted: string) =>
  words.some(
    (word) =>
      word === wanted ||
      (wanted.length > 2 && word.startsWith(wanted)) ||
      (/(ch|sh|x|z)$/.test(word) && wanted === `${word}e`) ||
      wanted === `${word}se`,
  );

/**
 * The tools that share a word with `query`, best first. A word counts double in
 * a tool's name, and rare words count more than ones most tools share, so
 * "get invoice" finds the invoice tools before two hundred other "get"s. Short
 * names win over long ones, so "list calls" finds `list_calls` itself first.
 */
function searchTools(defs: McpToolDef[], query: string): McpToolDef[] {
  const tools = defs.map((def) => ({
    def,
    name: searchWords(def.name),
    description: searchWords(
      compactDescription(def.description ?? "", MAX_TOOL_DESCRIPTION_CHARS),
    ),
    score: 0,
  }));
  for (const word of new Set(searchWords(query))) {
    const weights = tools.map(({ name, description }) =>
      hasWord(name, word) ? 2 : hasWord(description, word) ? 1 : 0,
    );
    const rarity = Math.log(1 + tools.length / Math.max(1, weights.filter(Boolean).length));
    tools.forEach((tool, i) => {
      tool.score += weights[i] * rarity;
    });
  }
  const usualLength = tools.reduce((total, { name }) => total + name.length, 0) / tools.length;
  const rank = ({ name, score }: (typeof tools)[number]) => score / (usualLength + name.length);
  return tools
    .filter(({ score }) => score > 0)
    .sort((a, b) => rank(b) - rank(a))
    .map(({ def }) => def);
}

/** What the model sent for an optional text input, whatever shape it took. */
const texts = (value: unknown): string[] =>
  [value].flat().filter((text): text is string => typeof text === "string" && text.trim() !== "");

function searchNote(found: number, query: string): string {
  if (found === 0) return `No tool matches "${query}". Try other words.`;
  if (found === 1) return `1 tool matches "${query}":`;
  return found > MAX_MCP_TOOLS
    ? `${found} tools match "${query}". The best ${MAX_MCP_TOOLS}:`
    : `${found} tools match "${query}", best first:`;
}

/** The answer to one `mcp_list_tools` call: every tool, or the ones asked for. */
export function toolListing(
  server: string,
  defs: McpToolDef[],
  asked: { tools?: unknown; search?: unknown },
): string {
  const names = texts(asked.tools);
  const query = compactDescription(texts(asked.search).join(" "), MAX_SEARCH_CHARS);
  const found = query ? searchTools(defs, query) : [];
  const header = [
    `${server} has ${defs.length} tool${defs.length === 1 ? "" : "s"}. Run one with ${MCP_CALL_TOOL_NAME}.`,
    ...names
      .filter((name) => !defs.some((def) => def.name === name))
      .map((name) => `${server} doesn't offer "${name}".`),
    ...(query ? [searchNote(found.length, query)] : []),
  ].join("\n");
  const picked = names.length > 0 || query !== "";
  const listed = picked
    ? [
        ...new Set([
          ...defs.filter((def) => names.includes(def.name)),
          ...found.slice(0, MAX_MCP_TOOLS),
        ]),
      ]
    : defs;
  // Tools it asked for show at least one in full, so a huge one can't send it
  // in circles.
  const listing = [
    header,
    ...listingLines(listed, MAX_LISTING_CHARS - header.length - 1, picked ? 1 : 0),
  ].join("\n");
  return listing.length > MAX_LISTING_CHARS
    ? `${listing.slice(0, MAX_LISTING_CHARS)}\n[listing truncated]`
    : listing;
}
