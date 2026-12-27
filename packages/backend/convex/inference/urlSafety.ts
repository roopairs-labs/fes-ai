// Guards the URLs we fetch server-side on a user's behalf: the MCP endpoint
// they enter plus the OAuth endpoints a server advertises during discovery.
// Two jobs:
//   1. require https, so decrypted headers / bearer tokens are never sent in
//      cleartext (the UI asks for https:// but the model never enforced it);
//   2. refuse hosts that are internal or special-purpose (loopback, private,
//      link-local, CGNAT, benchmark, documentation, multicast and reserved IP
//      literals in any form the URL parser produces, plus `.local`,
//      `.internal` and similar names) to blunt SSRF.
// The check reads the URL's own normalised hostname, so decimal, hex and
// octal IPv4 forms arrive dotted and IPv6 arrives compressed hex (an
// IPv4-mapped `::ffff:127.0.0.1` becomes `::ffff:7f00:1`). IPv6 forms that
// carry an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo) are judged
// by that embedded address.
// Convex's runtime has no DNS resolver, so this is literal-inspection only: it
// can't catch a public name that resolves to a private IP (or DNS
// rebinding). Redirects are never followed to an unchecked host: every
// caller either refuses them or re-checks each hop with this function.

type V4 = [number, number, number, number];

function parseIpv4(host: string): V4 | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  return m.slice(1).map(Number) as V4;
}

/** Special-purpose IPv4 ranges (RFC 6890 and friends) that must never be
 *  fetched on a user's behalf. */
function isBlockedIpv4([a, b, c]: V4): boolean {
  return (
    a === 0 || // "this network" 0.0.0.0/8
    a === 10 || // private 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private 172.16.0.0/12
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 192 && b === 168) || // private 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // benchmarking 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast 224/4, reserved 240/4, broadcast
  );
}

/** The eight 16-bit groups of an IPv6 literal, or null if it isn't one. */
function parseIpv6(host: string): number[] | null {
  let text = host;
  // A trailing dotted IPv4 (::ffff:1.2.3.4) becomes two hex groups.
  const tail = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text);
  if (tail) {
    const v4 = parseIpv4(tail[2]);
    if (!v4 || v4.some((n) => n > 255)) return null;
    text = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (s: string) => (s === "" ? [] : s.split(":"));
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function v4From(high: number, low: number): V4 {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function isBlockedIpv6(g: number[]): boolean {
  const zeroUpTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  // :: (unspecified), ::1 (loopback) and every IPv4-compatible ::a.b.c.d.
  if (zeroUpTo(6)) return true;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-translated ::ffff:0:a.b.c.d.
  if (zeroUpTo(5) && g[5] === 0xffff) return isBlockedIpv4(v4From(g[6], g[7]));
  if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return isBlockedIpv4(v4From(g[6], g[7]));
  // NAT64 well-known prefix 64:ff9b::/96 carries an IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isBlockedIpv4(v4From(g[6], g[7]));
  }
  // Local-use NAT64 64:ff9b:1::/48 only ever points inside a network.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;
  // 6to4 2002:a.b.c.d::/48 routes to the embedded IPv4 address.
  if (g[0] === 0x2002) return isBlockedIpv4(v4From(g[1], g[2]));
  // Teredo 2001:0::/32: the client's IPv4 is the last 32 bits, inverted.
  if (g[0] === 0x2001 && g[1] === 0) {
    return isBlockedIpv4(v4From(g[6] ^ 0xffff, g[7] ^ 0xffff));
  }
  return (
    (g[0] & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g[0] & 0xffc0) === 0xfec0 || // site-local fec0::/10 (deprecated)
    (g[0] & 0xff00) === 0xff00 || // multicast ff00::/8
    (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) || // discard 100::/64
    (g[0] === 0x2001 && g[1] === 0xdb8) // documentation 2001:db8::/32
  );
}

const BLOCKED_NAME_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"];

/** Whether a URL hostname (as `new URL` normalises it) is internal or
 *  special-purpose. Exported for tests. */
export function isBlockedHost(hostname: string): boolean {
  // Trailing dots name the same host ("localhost." is localhost).
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return true;
  if (host === "localhost" || BLOCKED_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  const v4 = parseIpv4(host);
  if (v4) return v4.some((n) => n > 255) || isBlockedIpv4(v4);
  if (host.includes(":")) {
    const v6 = parseIpv6(host);
    // An IPv6-looking host we can't parse is refused, not waved through.
    return v6 === null || isBlockedIpv6(v6);
  }
  return false;
}

/**
 * Validate a URL we're about to fetch server-side, returning the parsed `URL`.
 * Throws a user-facing error if it isn't an https URL pointing at a public host.
 */
export function assertSafeFetchUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That doesn't look like a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Enter a full https:// URL for the server.");
  }
  if (isBlockedHost(url.hostname)) {
    throw new Error("That host isn't allowed.");
  }
  return url;
}

/** A response body that went past its reader's byte cap. */
export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(
      `The answer was larger than ${Math.round(maxBytes / (1024 * 1024))} MiB, so it was not read.`,
    );
    this.name = "ResponseTooLargeError";
  }
}

/** The most of one answer we read. A caller whose good answers can be bigger names its own limit. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/**
 * Read a response body as text, refusing to buffer more than `maxBytes`.
 * A server we fetch on a user's behalf can send any amount, so nothing reads
 * a third-party body with `response.text()` or `.json()` directly. A body
 * over the cap (by its declared length or as it streams) is cancelled and
 * throws ResponseTooLargeError.
 */
export async function readTextCapped(response: Response, maxBytes = MAX_ANSWER_BYTES): Promise<string> {
  return new TextDecoder().decode(await readBytesCapped(response, maxBytes));
}

/** The same cap for a binary body (an image): the bytes, never more than
 *  `maxBytes` buffered. Throws ResponseTooLargeError like readTextCapped. */
export async function readBytesCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ResponseTooLargeError(maxBytes);
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The same cap for `response.json()`, which it otherwise behaves like. Parse
 *  a large answer here and not in the caller: a function that parses keeps the
 *  text in memory until it returns. */
export async function readJsonCapped(response: Response, maxBytes = MAX_ANSWER_BYTES): Promise<unknown> {
  return JSON.parse(await readTextCapped(response, maxBytes)) as unknown;
}
