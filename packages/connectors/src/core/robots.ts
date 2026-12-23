/**
 * Minimal robots.txt reader (RFC 9309): groups by user-agent, longest-match Allow/Disallow
 * with `*` and `$`, plus the non-standard Crawl-delay. Crawl-delay lines outside any group
 * apply to every agent.
 */
export type RobotsRules = {
  isAllowed(path: string): boolean;
  crawlDelaySeconds: number | null;
};

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };

export const ALLOW_ALL: RobotsRules = { isAllowed: () => true, crawlDelaySeconds: null };
export const DISALLOW_ALL: RobotsRules = { isAllowed: () => false, crawlDelaySeconds: null };

export function parseRobots(text: string, userAgentToken: string): RobotsRules {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  let globalDelay: number | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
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
    lastWasAgent = false;
    if (field === "crawl-delay") {
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds < 0) continue;
      if (current) current.crawlDelay = seconds;
      else globalDelay = seconds;
      continue;
    }
    if (!current || (field !== "allow" && field !== "disallow")) continue;
    if (field === "disallow" && value === "") continue;
    current.rules.push({ allow: field === "allow", pattern: value });
  }

  const token = userAgentToken.toLowerCase();
  const named = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = named.length > 0 ? named : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const groupDelay = chosen.map((g) => g.crawlDelay).find((d) => d !== null) ?? null;

  return {
    crawlDelaySeconds: groupDelay ?? globalDelay,
    isAllowed(path: string) {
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

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regex}${anchored ? "$" : ""}`).test(path);
}
