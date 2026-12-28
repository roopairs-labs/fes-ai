import { RobotsDisallowedError, SourceFormatError, SourceHttpError, SourceNetworkError } from "./errors";
import { DISALLOW_ALL, parseRobots, type RobotsRules } from "./robots";

export const USER_AGENT_TOKEN = "FES-AI-Connectors";
export const USER_AGENT = `${USER_AGENT_TOKEN}/0.1 (+https://github.com/roopairs-labs/fes-ai/tree/main/packages/connectors)`;

/** The network edge. Tests swap this for a fixture server; nothing else touches the network. */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Waits until one more request may be sent to `host` now, given at least `intervalMs` since
 * the last send to it, and records that send. Called right before every request (robots.txt,
 * each redirect hop), so spacing holds at send time. Share one gate across clients, or back it
 * with a shared table, to hold the limit across them.
 */
export type HostGate = (host: string, intervalMs: number, signal?: AbortSignal) => Promise<void>;

type HostStore = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
};

export type PoliteHttpOptions = {
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  /** Floor between requests to one host. A larger robots.txt Crawl-delay wins. */
  minIntervalMs?: number;
  robotsTtlMs?: number;
  /** Defaults to an in-memory gate for this instance. */
  gate?: HostGate;
  /**
   * Remembers hosts that turned us away, so every client that shares it leaves them alone.
   * Defaults to this instance's memory.
   */
  store?: HostStore;
  /** Keeps each site's robots.txt for `robotsTtlMs`, so clients that share it don't ask again. */
  robotsStore?: HostStore;
  /** Stops waits and requests (the user pressed Stop, or a deadline passed). */
  signal?: AbortSignal;
};

export type PoliteRequest = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
};

type RobotsEntry = { rules: Promise<RobotsRules>; expiresAt: number };

/** A response and its body. Only an ok one is read, so `text` is empty for the others. */
type Answer = { response: Response; text: string };

/** A host we leave alone until `until`, and the HTTP status that said so. */
type Quiet = { until: number; status: number };

/** A site's robots.txt as we read it, empty when it has none, and how long we go by it. */
type KeptRobots = { text: string; until: number };

/** The most of one answer we read. The largest real one is Rational's list, 1.3 MB on 2026-12-27. */
const MAX_ANSWER_MIB = 4;
const MAX_REDIRECTS = 3;
/** What a robots.txt is made of. A page sent in its place has none of these. */
const ROBOTS_LINE = /^[^\S\r\n]*(user-agent|allow|disallow|crawl-delay|sitemap)[^\S\r\n]*:/im;
const MAX_ROBOTS_REDIRECTS = 5;
/** How long an answer that turns us away keeps us off the host when it names no Retry-After. */
const QUIET_MS: Readonly<Record<number, number>> = {
  401: 60 * 60 * 1_000,
  403: 60 * 60 * 1_000,
  429: 60 * 1_000,
  451: 60 * 60 * 1_000,
};
/** How long a robots.txt that answered 429 or 5xx keeps us out without a Retry-After. */
const ROBOTS_UNAVAILABLE_TTL_MS = 60 * 60 * 1_000;
/** A Retry-After longer than this is capped; the source is simply skipped until then. */
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1_000;

/**
 * Fetch with a timeout, a named User-Agent, robots.txt checked before the first request to
 * each host, requests to one host spaced by max(floor, Crawl-delay) at send time, hosts that
 * turn us away left alone, and redirects followed only within the same origin after a fresh
 * robots check.
 */
export class PoliteHttp {
  private readonly transport: Transport;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly robotsTtlMs: number;
  private readonly gate: HostGate;
  private readonly signal: AbortSignal | undefined;
  private readonly store: HostStore;
  private readonly robotsStore: HostStore | undefined;
  private readonly robots = new Map<string, RobotsEntry>();

  constructor(options: PoliteHttpOptions = {}) {
    this.transport = options.transport ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
    this.signal = options.signal;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.sleep = (ms) => abortable(sleep(ms), this.signal);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.minIntervalMs = options.minIntervalMs ?? 1_000;
    this.robotsTtlMs = options.robotsTtlMs ?? 24 * 60 * 60 * 1_000;
    this.gate = options.gate ?? memoryGate(this.now, this.sleep);
    this.store = options.store ?? memoryStore();
    this.robotsStore = options.robotsStore;
  }

  async text(url: string, request: PoliteRequest = {}): Promise<string> {
    const origin = new URL(url).origin;
    let current = url;
    let currentRequest = request;
    for (let hop = 0; ; hop++) {
      const target = new URL(current);
      if (target.origin !== origin) throw new SourceHttpError(url, 310);
      const rules = await this.rulesFor(target);
      if (!rules.isAllowed(target.pathname + target.search)) throw new RobotsDisallowedError(current);
      const delayMs = Math.max(this.minIntervalMs, (rules.crawlDelaySeconds ?? 0) * 1_000);
      const { response, text } = await this.dispatch(target, delayMs, currentRequest);
      const location = isRedirect(response.status) ? response.headers.get("location") : null;
      if (location) {
        if (hop >= MAX_REDIRECTS) throw new SourceHttpError(url, response.status);
        current = new URL(location, target).href;
        // 303 (and a 301 or 302 after a POST, as browsers do) turns into a plain GET.
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentRequest.method === "POST")) {
          currentRequest = currentRequest.headers ? { headers: currentRequest.headers } : {};
        }
        continue;
      }
      if (!response.ok) {
        await this.leaveAlone(target.host, response);
        throw new SourceHttpError(current, response.status);
      }
      return text;
    }
  }

  async json(url: string, request: PoliteRequest = {}): Promise<unknown> {
    return JSON.parse(
      await this.text(url, {
        ...request,
        headers: { accept: "application/json", ...request.headers },
      }),
    );
  }

  /** Gate, then send once. Network failures pass only the error name (URLs can carry keys). */
  private async dispatch(target: URL, delayMs: number, request: PoliteRequest): Promise<Answer> {
    this.signal?.throwIfAborted();
    await this.stopIfQuiet(target);
    await abortable(this.gate(target.host, delayMs, this.signal), this.signal);
    // Another client may have been turned away while this one waited its turn.
    await this.stopIfQuiet(target);
    this.signal?.throwIfAborted();
    try {
      return await this.send(target, request);
    } catch (error) {
      if (this.signal?.aborted || error instanceof SourceFormatError) throw error;
      throw new SourceNetworkError(target.href, error instanceof Error ? error.name : "network error");
    }
  }

  private async stopIfQuiet(target: URL): Promise<void> {
    const quiet = await this.quietFor(target.host);
    if (quiet) throw new SourceHttpError(target.href, quiet.status);
  }

  private async quietFor(host: string): Promise<Quiet | undefined> {
    const quiet = (await this.store.get(quietKey(host)).catch(() => undefined)) as Quiet | undefined;
    return quiet && quiet.until > this.now() ? quiet : undefined;
  }

  /** Remembers a host that turned us away or named a time to come back. Returns that time in ms. */
  private async leaveAlone(host: string, response: Response): Promise<number | null> {
    const { status } = response;
    const asked = status === 429 || status === 503 ? retryAfterMs(response.headers.get("retry-after"), this.now()) : null;
    const ms = asked ?? QUIET_MS[status];
    if (ms !== undefined) {
      const quiet: Quiet = { until: this.now() + ms, status };
      const known = await this.quietFor(host);
      if (!known || known.until < quiet.until) await this.store.set(quietKey(host), quiet).catch(() => undefined);
    }
    return asked;
  }

  private rulesFor(target: URL): Promise<RobotsRules> {
    const cached = this.robots.get(target.origin);
    if (cached && this.now() < cached.expiresAt) return cached.rules;
    const entry: RobotsEntry = { rules: Promise.resolve(DISALLOW_ALL), expiresAt: this.now() + this.robotsTtlMs };
    entry.rules = this.readRobots(target, entry);
    this.robots.set(target.origin, entry);
    return entry.rules;
  }

  private async readRobots(target: URL, entry: RobotsEntry): Promise<RobotsRules> {
    const kept = (await this.robotsStore?.get(robotsKey(target.origin)).catch(() => undefined)) as KeptRobots | undefined;
    if (!kept || kept.until <= this.now()) return this.fetchRobots(target, entry);
    entry.expiresAt = kept.until;
    return parseRobots(kept.text, USER_AGENT_TOKEN);
  }

  /** RFC 9309: 4xx means no rules; 429, 5xx or a network failure means stay out for a while. */
  private async fetchRobots(target: URL, entry: RobotsEntry): Promise<RobotsRules> {
    let url = new URL("/robots.txt", target.origin);
    try {
      for (let hop = 0; hop <= MAX_ROBOTS_REDIRECTS; hop++) {
        const { response, text } = await this.dispatch(url, this.minIntervalMs, {});
        const location = isRedirect(response.status) ? response.headers.get("location") : null;
        if (location) {
          url = new URL(location, url);
          continue;
        }
        const none = response.status >= 400 && response.status < 500 && response.status !== 429;
        if (response.ok || none) {
          const kept: KeptRobots = { text, until: entry.expiresAt };
          if (isRobotsAnswer(response, text)) await this.robotsStore?.set(robotsKey(target.origin), kept).catch(() => undefined);
          return parseRobots(text, USER_AGENT_TOKEN);
        }
        const retry = await this.leaveAlone(url.host, response);
        entry.expiresAt = this.now() + (retry ?? ROBOTS_UNAVAILABLE_TTL_MS);
        return DISALLOW_ALL;
      }
      entry.expiresAt = this.now() + ROBOTS_UNAVAILABLE_TTL_MS;
      return DISALLOW_ALL;
    } catch (error) {
      // Stopped, or a host we are leaving alone: neither says anything about its robots.txt.
      if (this.signal?.aborted || error instanceof SourceHttpError) {
        entry.expiresAt = 0;
        throw error;
      }
      entry.expiresAt = this.now() + ROBOTS_UNAVAILABLE_TTL_MS;
      return DISALLOW_ALL;
    }
  }

  private async send(target: URL, request: PoliteRequest): Promise<Answer> {
    const done = new AbortController();
    const init: RequestInit = {
      method: request.method ?? "GET",
      headers: { "user-agent": USER_AGENT, ...request.headers },
      signal: combine(combine(timeoutSignal(this.timeoutMs), done.signal), this.signal),
      redirect: "manual",
    };
    if (request.body !== undefined) init.body = request.body;
    const response = await this.transport(target.href, init);
    try {
      return { response, text: response.ok ? await bodyText(response, target.host) : "" };
    } finally {
      // Convex downloads even a cancelled or unread body to its end. Only an abort stops it.
      done.abort();
    }
  }
}

/** One instance's gate: per host, sends wait in line and stay `intervalMs` apart. */
export function memoryGate(now: () => number, sleep: (ms: number) => Promise<void>): HostGate {
  const lastSent = new Map<string, number>();
  const line = new Map<string, Promise<void>>();
  return (host, intervalMs, signal) => {
    const previous = line.get(host) ?? Promise.resolve();
    const turn = previous.then(async () => {
      signal?.throwIfAborted();
      const last = lastSent.get(host);
      if (last !== undefined) {
        const wait = last + intervalMs - now();
        if (wait > 0) await sleep(wait);
      }
      lastSent.set(host, now());
    });
    line.set(host, turn.catch(() => undefined));
    return turn;
  };
}

function memoryStore(): HostStore {
  const values = new Map<string, unknown>();
  return {
    get: async (key) => values.get(key),
    set: async (key, value) => void values.set(key, value),
  };
}

function quietKey(host: string): string {
  return `quiet:${host}`;
}

function robotsKey(origin: string): string {
  return `robots:${origin}`;
}

/** The file itself, or word that there is none. A 403, or a page in the file's place, may soon be over. */
function isRobotsAnswer(response: Response, text: string): boolean {
  if (response.ok) return !text.trim() || ROBOTS_LINE.test(text);
  return response.status === 404 || response.status === 410;
}

/** `response.text()` that gives up on an answer once it passes MAX_ANSWER_MIB. */
async function bodyText(response: Response, host: string): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_ANSWER_MIB * 1024 * 1024) throw new SourceFormatError(host, `more than ${MAX_ANSWER_MIB} MiB`);
    text += decoder.decode(value, { stream: true });
  }
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** Retry-After as seconds or an HTTP date, in ms from now, capped. */
export function retryAfterMs(value: string | null, now: number): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(value) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/** Rejects as soon as `signal` stops. It always listens to `promise`, so that one's own rejection is never unhandled. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function combine(a: AbortSignal, b: AbortSignal | undefined): AbortSignal {
  if (!b) return a;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  a.addEventListener("abort", abort, { once: true });
  b.addEventListener("abort", abort, { once: true });
  if (a.aborted || b.aborted) controller.abort();
  return controller.signal;
}

/** AbortSignal.timeout where the runtime has it (Bun, Node), a timer elsewhere (some edge runtimes). */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
