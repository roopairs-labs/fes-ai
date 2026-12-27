/** The code of a request refused for a permission the sign-in or key lacks. */
export const MISSING_PERMISSION = "MISSING_PERMISSION";

/** `name=value` or `name="value"` in a header (RFC 9110, section 11.2). */
const PARAMETER = /(?<![\w-])([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/g;
/** What a permission's name can be made of (RFC 6749, section 3.3). */
const NAME = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
/** The longest list we keep. Cloudflare has 400 permissions, in 8,100
 *  characters. */
const MAX_SCOPE_LENGTH = 16_000;

/** Lists of permissions as one, each name once and the first ones first. */
export function joinScopes(...lists: (string | undefined)[]): string {
  const names = new Set(lists.flatMap((list) => list?.split(" ") ?? []));
  let joined = "";
  for (const name of names) {
    if (joined.length + name.length >= MAX_SCOPE_LENGTH) break;
    if (NAME.test(name)) joined += joined ? ` ${name}` : name;
  }
  return joined;
}

/**
 * What a server says when it refuses a request because the sign-in or key lacks
 * a permission (RFC 6750, section 3.1): the permissions the request needs, or
 * "" when it doesn't name them, and why. Undefined for any other refusal.
 */
export function missingPermission(headers: Headers): { scope: string; reason: string } | undefined {
  const said = new Map<string, string>();
  for (const [, name, quoted, plain] of (headers.get("www-authenticate") ?? "").matchAll(PARAMETER)) {
    const key = name.toLowerCase();
    if (!said.has(key)) said.set(key, quoted?.replace(/\\(.)/g, "$1") ?? plain);
  }
  if (said.get("error") !== "insufficient_scope") return undefined;
  const scope = joinScopes(said.get("scope"));
  return {
    scope,
    reason:
      said.get("error_description") ||
      `It needs a permission the user's sign-in or key doesn't have${scope ? `: ${scope}` : "."}`,
  };
}
