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
  partialApprovals?: unknown;
  openedRecord?: unknown;
  answerBlock?: unknown;
  approvalReads?: unknown;
};

type OauthClientSetting =
  | { kind: "unconfigured" }
  | { kind: "invalid" }
  | { kind: "registered"; id: string };

export function connectedAppFor(url: string): ConnectedApp | undefined {
  const address = httpsAddress(url);
  const apps = address ? configEntries().flatMap((entry, index) => readEntry(entry, index) ?? []) : [];
  return apps.find(({ mcpUrl }) => mcpUrl === address);
}

export function connectedAppOauthClientFor(url: string): OauthClientSetting {
  const address = httpsAddress(url);
  if (!address) return { kind: "unconfigured" };
  const matches = configEntries().flatMap((entry, index) => (
    entryAddress(entry) === address ? [{ entry: entry as Record<string, unknown>, index }] : []
  ));
  const named = matches.find(({ entry }) => Object.hasOwn(entry, "oauthClientId"));
  if (!named) return { kind: "unconfigured" };
  if (matches.length > 1) {
    console.warn(`[connected apps] entries ${matches.map(({ index }) => index).join(", ")} have an ambiguous oauthClientId`);
    return { kind: "invalid" };
  }
  const id = named.entry.oauthClientId;
  if (typeof id !== "string" || id.length === 0 || id.length > 512 || /[^!-~]/.test(id)) {
    console.warn(`[connected apps] entry ${named.index} has an unreadable oauthClientId`);
    return { kind: "invalid" };
  }
  return { kind: "registered", id };
}

function configEntries(): unknown[] {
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
  return entries;
}

/** The entry, or null when it has no usable address. A part that can't be read
 *  is left out, and the rest of the entry still counts. */
function readEntry(entry: unknown, index: number): ConnectedApp | null {
  const address = entryAddress(entry);
  if (!address) {
    console.warn(`[connected apps] entry ${index} has no https mcpUrl, so it is ignored`);
    return null;
  }
  const { aiOff, checkSignIn, partialApprovals, openedRecord, answerBlock, approvalReads } = entry as Record<string, unknown>;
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
    ...(answerBlock !== undefined ? { answerBlock } : {}),
    ...(approvalReads !== undefined ? { approvalReads } : {}),
  };
}

function entryAddress(entry: unknown): string | null {
  const { mcpUrl } = (entry ?? {}) as Record<string, unknown>;
  return typeof mcpUrl === "string" ? httpsAddress(mcpUrl) : null;
}

function httpsAddress(url: string): string | null {
  try {
    const { protocol, href } = new URL(url);
    return protocol === "https:" ? href : null;
  } catch {
    return null;
  }
}
