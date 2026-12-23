import { RobotsDisallowedError, SourceHttpError, SourceNetworkError } from "./errors";
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, type RobotsRules } from "./robots";

export const USER_AGENT_TOKEN = "FES-AI-Connectors";
export const USER_AGENT = `${USER_AGENT_TOKEN}/0.1 (+https://github.com/roopairs-labs/fes-ai/tree/main/packages/connectors)`;

/** The network edge. Tests swap this for a fixture server; nothing else touches the network. */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

export type PoliteHttpOptions = {
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  /** Floor between requests to one host. A larger robots.txt Crawl-delay wins. */
  minIntervalMs?: number;
  robotsTtlMs?: number;
};

export type PoliteRequest = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
};

type RobotsEntry = { rules: Promise<RobotsRules>; fetchedAt: number };

/**
 * Fetch with a timeout, a named User-Agent, robots.txt checked before the first request to
 * each host, and requests to one host spaced by max(1 s, Crawl-delay).
 */
export class PoliteHttp {
  private readonly transport: Transport;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly robotsTtlMs: number;
  private readonly robots = new Map<string, RobotsEntry>();
  private readonly nextSlot = new Map<string, number>();

  constructor(options: PoliteHttpOptions = {}) {
    this.transport = options.transport ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.minIntervalMs = options.minIntervalMs ?? 1_000;
    this.robotsTtlMs = options.robotsTtlMs ?? 24 * 60 * 60 * 1_000;
  }

  async text(url: string, request: PoliteRequest = {}): Promise<string> {
    const target = new URL(url);
    const rules = await this.rulesFor(target);
    if (!rules.isAllowed(target.pathname + target.search)) throw new RobotsDisallowedError(url);
    const delayMs = Math.max(this.minIntervalMs, (rules.crawlDelaySeconds ?? 0) * 1_000);
    await this.waitTurn(target.host, delayMs);
    let response: Response;
    try {
      response = await this.send(url, request);
    } catch (error) {
      // Transport errors can echo the full URL, key included, so only the error name passes through.
      throw new SourceNetworkError(url, error instanceof Error ? error.name : "network error");
    }
    if (!response.ok) throw new SourceHttpError(url, response.status);
    return response.text();
  }

  async json(url: string, request: PoliteRequest = {}): Promise<unknown> {
    return JSON.parse(
      await this.text(url, {
        ...request,
        headers: { accept: "application/json", ...request.headers },
      }),
    );
  }

  private rulesFor(target: URL): Promise<RobotsRules> {
    const cached = this.robots.get(target.origin);
    if (cached && this.now() - cached.fetchedAt < this.robotsTtlMs) return cached.rules;
    const rules = this.fetchRobots(target);
    this.robots.set(target.origin, { rules, fetchedAt: this.now() });
    return rules;
  }

  /** RFC 9309: 4xx means no rules, 5xx or a network failure means stay out. */
  private async fetchRobots(target: URL): Promise<RobotsRules> {
    await this.waitTurn(target.host, this.minIntervalMs);
    try {
      const response = await this.send(`${target.origin}/robots.txt`, {});
      if (response.ok) return parseRobots(await response.text(), USER_AGENT_TOKEN);
      return response.status >= 400 && response.status < 500 ? ALLOW_ALL : DISALLOW_ALL;
    } catch {
      return DISALLOW_ALL;
    }
  }

  private async waitTurn(host: string, intervalMs: number): Promise<void> {
    const now = this.now();
    const start = Math.max(now, this.nextSlot.get(host) ?? 0);
    this.nextSlot.set(host, start + intervalMs);
    if (start > now) await this.sleep(start - now);
  }

  private send(url: string, request: PoliteRequest): Promise<Response> {
    const init: RequestInit = {
      method: request.method ?? "GET",
      headers: { "user-agent": USER_AGENT, ...request.headers },
      signal: timeoutSignal(this.timeoutMs),
      redirect: "follow",
    };
    if (request.body !== undefined) init.body = request.body;
    return this.transport(url, init);
  }
}

/** AbortSignal.timeout where the runtime has it (Bun, Node), a timer elsewhere (some edge runtimes). */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
