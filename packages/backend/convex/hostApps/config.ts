/* The apps whose users may open FES AI with a sign-in pass. FES_HOST_APPS holds
   a JSON list with one entry per app. Unset means that nobody can sign in this
   way. This repository is public, so no app is named here.
   docs/fes/cloud/host-app-sign-in.md has every field. */

export type HostApp = {
  /** What the app calls itself in a pass's `iss`. */
  issuer: string;
  /** What people call it. */
  name: string;
  /** The site its sign-in form is on. */
  origin: string;
  /** Its public keys. Two while it changes from one to the other. */
  publicKeys: JsonWebKey[];
  /** The app's MCP server, when people can also connect the app here. */
  mcpUrl?: string;
};

export function hostApps(): HostApp[] {
  const raw = process.env.FES_HOST_APPS?.trim();
  if (!raw) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    entries = undefined;
  }
  if (!Array.isArray(entries)) {
    console.warn("[host apps] FES_HOST_APPS isn't a JSON list, so it is ignored");
    return [];
  }
  return entries.flatMap((entry: unknown, index) => {
    const app = readEntry(entry);
    if (!app) console.warn(`[host apps] entry ${index} can't be read, so it is ignored`);
    return app ?? [];
  });
}

/** The whole entry has to be right: a wrong part could let someone in. */
function readEntry(entry: unknown): HostApp | null {
  const { issuer, name, origin, publicKeys, mcpUrl } = (entry ?? {}) as Record<string, unknown>;
  if (!isText(issuer) || !isText(name) || !isOrigin(origin)) return null;
  if (!Array.isArray(publicKeys) || publicKeys.length === 0 || !publicKeys.every(isPublicKey)) return null;
  if (mcpUrl !== undefined && !isText(mcpUrl)) return null;
  return { issuer, name, origin, publicKeys, ...(mcpUrl ? { mcpUrl } : {}) };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** https, or this machine. Written the way a browser sends it. */
function isOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const { origin, protocol, hostname } = new URL(value);
    const local = hostname === "localhost" || hostname === "127.0.0.1";
    return origin === value && (protocol === "https:" || (protocol === "http:" && local));
  } catch {
    return false;
  }
}

/** A P-256 key without its private half, which must never be in here. */
function isPublicKey(value: unknown): value is JsonWebKey {
  const { kty, crv, x, y, d } = (value ?? {}) as Record<string, unknown>;
  return kty === "EC" && crv === "P-256" && isText(x) && isText(y) && d === undefined;
}
