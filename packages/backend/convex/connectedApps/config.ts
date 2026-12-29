import { parseAiOffRule, type AiOffRule } from "./aiOff";

/* What FES AI has to know about an app people connect, beyond its address.
   FES_CONNECTED_APPS holds a JSON list with one entry per app. This repository
   is public, so no app is named here. An app without an entry works like any
   other MCP server. docs/fes/cloud/connected-app-config.md has every field. */

export type ConnectedApp = {
  /** The app's MCP server. An entry is found by this exact address and never by
   *  a name, because people name their own servers. */
  mcpUrl: string;
  /** The answer that means its AI access is turned off. */
  aiOff?: AiOffRule;
  /** Ask it whether the person is still signed in before each reply
   *  (signInCheck.ts). */
  checkSignIn?: true;
  /** As written. agentKit reads these two. */
  partialApprovals?: unknown;
  openedRecord?: unknown;
};

export function connectedAppFor(url: string): ConnectedApp | undefined {
  const address = httpsAddress(url);
  return address ? connectedApps().find(({ mcpUrl }) => mcpUrl === address) : undefined;
}

function connectedApps(): ConnectedApp[] {
  const raw = process.env.FES_CONNECTED_APPS?.trim();
  if (!raw) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    entries = undefined;
  }
  if (!Array.isArray(entries)) {
    console.warn("[connected apps] FES_CONNECTED_APPS isn't a JSON list, so it is ignored");
    return [];
  }
  return entries.flatMap((entry: unknown, index) => readEntry(entry, index) ?? []);
}

/** The entry, or null when it has no usable address. A part that can't be read
 *  is left out, and the rest of the entry still counts. */
function readEntry(entry: unknown, index: number): ConnectedApp | null {
  const { mcpUrl, aiOff, checkSignIn, partialApprovals, openedRecord } = (entry ?? {}) as Record<string, unknown>;
  const address = typeof mcpUrl === "string" ? httpsAddress(mcpUrl) : null;
  if (!address) {
    console.warn(`[connected apps] entry ${index} has no https mcpUrl, so it is ignored`);
    return null;
  }
  const rule = parseAiOffRule(aiOff);
  if (aiOff !== undefined && !rule) {
    console.warn(`[connected apps] entry ${index} has an aiOff that can't be read, so it is ignored`);
  }
  if (checkSignIn !== undefined && typeof checkSignIn !== "boolean") {
    console.warn(`[connected apps] entry ${index} has a checkSignIn that isn't true or false, so it is ignored`);
  }
  return {
    mcpUrl: address,
    ...(rule ? { aiOff: rule } : {}),
    ...(checkSignIn === true ? { checkSignIn } : {}),
    ...(partialApprovals !== undefined ? { partialApprovals } : {}),
    ...(openedRecord !== undefined ? { openedRecord } : {}),
  };
}

function httpsAddress(url: string): string | null {
  try {
    const { protocol, href } = new URL(url);
    return protocol === "https:" ? href : null;
  } catch {
    return null;
  }
}
