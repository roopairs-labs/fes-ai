import { knownTool } from "./knownTools";

/* What an approval card says a call would do. The browser reads this file too,
   so it imports nothing from the server.

   The words can come from outside: a server picks its tools' names, titles and
   descriptions. So the line at the top of a card is either ours (knownTools.ts)
   or made of the name of the tool that runs, in quotes when we don't know the
   app. A title or description is only shown next to it, as something the app
   says, and never reaches the model or the line in the chat. */

/** Where an action's line comes from:
 *  - reads: our words, for a tool that can't send, change or delete anything.
 *  - ours: our words, for one that can.
 *  - named: the name of a tool from Composio's list.
 *  - outside: the name a server we don't know gave it. */
export type Wording = "reads" | "ours" | "named" | "outside";

/** An app's own words about a tool. */
export type AppSays = { title?: string; description?: string };

/** Composio's dispatcher: one call runs every toolkit action named in
 *  `tools[].tool_slug`, reads and writes alike (docs.composio.dev, meta tool
 *  multi_execute_tool: `tools` is 1 to 50 `{ tool_slug, arguments }`). */
export const COMPOSIO_MULTI_EXECUTE_TOOL = "COMPOSIO_MULTI_EXECUTE_TOOL";
const MAX_COMPOSIO_INNER_CALLS = 50;

const MAX_NAME_CHARS = 80;
const MAX_TITLE_CHARS = 100;
const MAX_DESCRIPTION_CHARS = 600;

function parsed(rawArguments: string | undefined): unknown {
  try {
    return JSON.parse(rawArguments?.trim() || "{}");
  } catch {
    return undefined;
  }
}

/** The actions inside a COMPOSIO_MULTI_EXECUTE_TOOL call, or null when the
 *  arguments are not that shape (then nothing inside counts as audited). */
export function composioInnerCalls(
  rawArguments: string | undefined,
): { slug: string; arguments: unknown }[] | null {
  const tools = (parsed(rawArguments) as { tools?: unknown } | null | undefined)?.tools;
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_COMPOSIO_INNER_CALLS) {
    return null;
  }
  const calls: { slug: string; arguments: unknown }[] = [];
  for (const item of tools) {
    const { tool_slug: slug, arguments: args } = (item ?? {}) as { tool_slug?: unknown; arguments?: unknown };
    if (typeof slug !== "string" || !slug.trim()) return null;
    calls.push({ slug: slug.trim(), arguments: args ?? {} });
  }
  return calls;
}

/** The names of those actions, or null. */
export function composioInnerSlugs(rawArguments: string | undefined): string[] | null {
  return composioInnerCalls(rawArguments)?.map(({ slug }) => slug) ?? null;
}

/** Every mark that can pass for a quotation mark: the real ones, primes,
 *  accents, modifier letters, the Hebrew ones and the ditto mark. */
const QUOTE_LIKE =
  /[\p{Quotation_Mark}\p{Pi}\p{Pf}\u0060\u00B4\u02B9\u02BA\u02BC\u02CA\u02CB\u02DD\u02EE\u05F3\u05F4\u2032-\u2037\u2057\u275B-\u2760\u3003\u301D-\u301F\uFF02\uFF07]/gu;

/** Text from outside as one line of plain characters: nothing hidden or turned
 *  around, and no quotation marks, so it can't end the quotes it's shown in. */
export function cleanWords(text: string, maxChars: number): string {
  const line = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .replace(/[\p{Cf}\p{DI}\p{Co}\p{Cs}\uFFFC]/gu, "")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(QUOTE_LIKE, "'")
    // Two in a row read as one double mark.
    .replace(/'(?:\s?')+/g, "'")
    .trim();
  const characters = [...line];
  return characters.length > maxChars ? `${characters.slice(0, maxChars).join("").trimEnd()}…` : line;
}

/** "GMAIL_SEND_EMAIL" and "createWorkOrder" as words, in any alphabet. */
export function nameWords(tool: string): string[] {
  return tool
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** A tool's name in plain words. "GMAIL_SEND_EMAIL" on Gmail reads "Send email
 *  with Gmail": Composio's names start with the toolkit. On a server we don't
 *  know, the name is its own, so it's quoted: "Use “Create work order” in
 *  Work Orders". */
export function describeToolAction(tool: string, integration: string, preset?: string): string {
  const words = nameWords(cleanWords(tool, Infinity));
  const app = cleanWords(integration, MAX_NAME_CHARS);
  const presetKey = preset?.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (presetKey && words.length > 1 && words[0] === presetKey) words.shift();
  const phrase = words.join(" ") || cleanWords(tool, Infinity);
  const sentence = `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;
  return presetKey ? `${sentence} with ${app}` : `Use “${sentence}” in ${app}`;
}

export type DescribedCall = { actions: string[]; wording: Wording[] };

function describeAction(
  server: { name: string; preset?: string },
  tool: string,
  args: unknown,
): { action: string; wording: Wording } {
  const known = knownTool(server.preset, tool);
  if (!known) {
    return {
      action: describeToolAction(tool, server.name, server.preset),
      wording: server.preset ? "named" : "outside",
    };
  }
  const fields = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const says = typeof known.says === "string" ? known.says : known.says(fields);
  return {
    action: says.replace("{app}", () => cleanWords(server.name, MAX_NAME_CHARS)),
    wording: known.reads ? "reads" : "ours",
  };
}

/** What a gated call would do, one line per action. Composio's dispatcher
 *  lists each action inside it. Another server's tool can have that name too,
 *  and what is inside its arguments says nothing about what it does. */
export function describeGatedCall(
  server: { name: string; preset?: string },
  tool: string,
  rawArguments: string | undefined,
): DescribedCall {
  if (tool === COMPOSIO_MULTI_EXECUTE_TOOL && server.preset) {
    const calls = composioInnerCalls(rawArguments);
    if (!calls) {
      return {
        actions: [`Run a batch of actions with ${cleanWords(server.name, MAX_NAME_CHARS)}`],
        wording: ["named"],
      };
    }
    const described = calls.map((call) => describeAction(server, call.slug, call.arguments));
    return {
      actions: described.map(({ action }) => action),
      wording: described.map(({ wording }) => wording),
    };
  }
  const { action, wording } = describeAction(server, tool, parsed(rawArguments));
  return { actions: [action], wording: [wording] };
}

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** What the app itself says about a tool, without what the card says already.
 *  Undefined when that leaves nothing. */
export function appSays(tool: { name: string; title?: string; description?: string }): AppSays | undefined {
  const title = cleanWords(tool.title ?? "", MAX_TITLE_CHARS);
  const description = cleanWords(tool.description ?? "", MAX_DESCRIPTION_CHARS);
  const said = {
    ...(title && letters(title) !== letters(tool.name) ? { title } : {}),
    ...(description && ![letters(tool.name), letters(title)].includes(letters(description)) ? { description } : {}),
  };
  return said.title || said.description ? said : undefined;
}

/** The line in the chat once someone approves. It leaves out the account and
 *  what is sent to whom, which are on the card. */
export function approvedLine(actions: readonly string[], integration: string): string {
  return actions.length === 1
    ? `Approved: ${actions[0]}.`
    : `Approved: ${actions.length} actions in ${cleanWords(integration, MAX_NAME_CHARS)}.`;
}

/** What the model reads in its place: which call was approved, and who makes it. */
export function approvedInstruction(card: { tool?: string; server?: string }): string {
  return `Approved. FES AI runs "${card.tool}" on ${card.server} itself.`;
}

/** What the chat showed, and the model read, until Dec 27, 2026. */
const OLD_APPROVED_LINE = /^Approved\. Go ahead and run "([\w./:-]{1,128})" on ((?:(?!\. ).)+)\.$/;

const APPROVED_LINE = /^Approved: .+\.$/;

/** Whether we wrote this message after an approval, so it names an app and
 *  maybe a tool. A branch loses `approvalContinuation` and an edited line keeps
 *  it, so the words decide. What a person sends is marked `typed`. */
export function isApprovalLine({ role, content, typed }: { role: string; content: string; typed?: boolean }): boolean {
  return role === "user" && !typed && (OLD_APPROVED_LINE.test(content) || APPROVED_LINE.test(content));
}

/** A saved message as the chat shows it: an old line after an approval reads
 *  like a new one. */
export function readableMessage(content: string): string {
  const [, tool, integration] = OLD_APPROVED_LINE.exec(content) ?? [];
  if (!tool || !integration) return content;
  // The line doesn't say where the app came from. Composio's names start with it.
  const toolkit = letters(integration);
  const preset = /^[A-Z0-9_]+$/.test(tool) && nameWords(tool)[0] === toolkit ? toolkit : undefined;
  return approvedLine([describeToolAction(tool, integration, preset)], integration);
}
