/**
 * Minimal robots.txt reader (RFC 9309): groups by user-agent, longest-match Allow/Disallow
 * with `*` and `$`, exact product-token matching, percent-normalized paths, plus the
 * non-standard Crawl-delay. Crawl-delay lines outside any group apply to every agent.
 */
export type RobotsRules = {
  isAllowed(path: string): boolean;
  crawlDelaySeconds: number | null;
};

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };

export const DISALLOW_ALL: RobotsRules = { isAllowed: () => false, crawlDelaySeconds: null };

export function parseRobots(text: string, userAgentToken: string): RobotsRules {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  let globalDelay: number | null = null;

  for (const rawLine of text.split(/[\r\n]+/)) {
    const line = (rawLine.split("#", 1)[0] ?? "").trim();
    const sep = line.indexOf(":");
    if (sep < 0) continue;
    const field = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();

    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    // Only group members end a run of user-agent lines. Sitemap and unknown
    // records sit outside groups (RFC 9309 2.2.4), so they change nothing.
    if (field === "crawl-delay") {
      lastWasAgent = false;
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds < 0) continue;
      if (current) current.crawlDelay = seconds;
      else globalDelay = seconds;
      continue;
    }
    if (field !== "allow" && field !== "disallow") continue;
    lastWasAgent = false;
    if (!current) continue;
    if (field === "disallow" && value === "") continue;
    current.rules.push({ allow: field === "allow", pattern: normalizePath(value) });
  }

  // RFC 9309 2.2.1: the product token matches a user-agent line exactly, case-insensitively.
  const token = userAgentToken.toLowerCase();
  const named = groups.filter((g) => g.agents.includes(token));
  const chosen = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const groupDelay = chosen.map((g) => g.crawlDelay).find((d) => d !== null) ?? null;

  return {
    crawlDelaySeconds: groupDelay ?? globalDelay,
    isAllowed(rawPath: string) {
      const path = normalizePath(rawPath);
      let best: Rule | null = null;
      for (const rule of rules) {
        if (!matches(rule.pattern, path)) continue;
        const longer = !best || rule.pattern.length > best.pattern.length;
        const tieGoesToAllow = best && rule.pattern.length === best.pattern.length && rule.allow;
        if (longer || tieGoesToAllow) best = rule;
      }
      return best ? best.allow : true;
    },
  };
}

/** RFC 3986 normalization for comparing paths: non-ASCII is percent-encoded,
 *  escapes of unreserved characters are decoded, other escapes get upper-case hex. */
export function normalizePath(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+/g, (run) => encodeURIComponent(run))
    .replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9\-._~]/.test(char) ? char : `%${hex.toUpperCase()}`;
    });
}

/** `*` stands for anything. Each part is taken where it first fits, so a rule
 *  with many stars is as quick as one with none. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const [start = "", ...parts] = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(start)) return false;
  const end = anchored ? parts.pop() : undefined;
  let at = start.length;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!anchored) return true;
  return end === undefined ? at === path.length : at + end.length <= path.length && path.endsWith(end);
}
