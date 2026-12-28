import type { Transport } from "@axiomhq/logging";
import type { CaptureLogOptions, CaptureResult } from "posthog-js";

/* The one place app analytics (PostHog, Axiom) is scrubbed before anything
   leaves for a vendor. Three kinds of URL detail must never arrive there:

   - The tokens of private links. /invite/<token> opens a Service Company's
     invite, and /share, /doc and /visual open what someone shared. A link is
     for the people it was given to, and analytics has no use for it. The SDKs
     pick it up on their own
     (pathname, current URL, referrer, session entry URL, initial person
     props, autocaptured hrefs, heatmap keys, request logs), and Clerk can
     carry it percent-encoded inside a redirect_url.
   - One-time sign-in tickets. Clerk sends people back with one in the query
     (__clerk_ticket, among its other __clerk_ parameters) and /try passes
     its own as ticket=. Until it is used, a ticket signs in whoever has it.
   - URL fragments. The chat hands products to /orders in the hash
     (#url=&qty=&title=) precisely so they stay out of server logs; the
     browser SDKs would otherwise read them straight off location.href.

   Scrubbing every string, keys included, rather than a list of known
   property names is deliberate: the SDKs add URL-bearing properties release
   by release, and a list goes stale silently. */

const LINK_TOKEN =
  /((?:\/|%(?:25)*2f)(?:invite|share|doc|visual)(?:\/|%(?:25)*2f))[^/?#&\s"'<>\\]+/gi;
const SIGN_IN_TICKET = /((?:__clerk_\w+|ticket)(?:=|%(?:25)*3d))[^&#\s"'<>\\]+/gi;
const URL_FRAGMENT = /((?:https?:\/\/|\/)[^\s"'<>#]*)#[^\s"'<>]*/gi;
const ENCODED_FRAGMENT = /%(?:25)*23[^&\s"'<>#]*/gi;

export const TOKEN_PLACEHOLDER = "[token]";

export function redactTelemetryString(value: string): string {
  return value
    .replace(LINK_TOKEN, `$1${TOKEN_PLACEHOLDER}`)
    .replace(SIGN_IN_TICKET, `$1${TOKEN_PLACEHOLDER}`)
    .replace(URL_FRAGMENT, "$1")
    .replace(ENCODED_FRAGMENT, "");
}

/** What JSON writes for a value. A URL, a date or a browser timing entry says
 *  so itself, through `toJSON`, and shows no fields before that. */
function asWritten(value: unknown): unknown {
  const toJSON = (value as { toJSON?: unknown } | null | undefined)?.toJSON;
  return typeof toJSON === "function" ? toJSON.call(value) : value;
}

/** Deep copy, as JSON would write it, with every string value and object key
 *  scrubbed. */
export function redactTelemetry<T>(value: T): T {
  const written = asWritten(value);
  if (typeof written === "string") return redactTelemetryString(written) as T;
  if (Array.isArray(written)) return written.map(redactTelemetry) as T;
  if (typeof written === "object" && written !== null) {
    return Object.fromEntries(
      Object.entries(written).map(([key, inner]) => [
        redactTelemetryString(key),
        redactTelemetry(inner),
      ]),
    ) as T;
  }
  return written as T;
}

/** The request headers an error log keeps, the same ones the proxy logs. */
const LOGGED_HEADERS = ["host", "referer", "user-agent"];

/** Next hands an error logger every request header, the session cookie
 *  included, so the log takes only the ones that help find a bug. */
export function loggedHeaders(headers: NodeJS.Dict<string | string[]>) {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => LOGGED_HEADERS.includes(name)));
}

/**
 * PostHog `before_send`. Runs on every event the SDK sends, explicit and
 * automatic alike. Replay is off for the beta (lib/posthog.ts); any
 * `$snapshot` that still appears is dropped, because replay ships page
 * content compressed, out of reach of any scrubber. A page view goes without
 * the tab's title: in a chat that is the chat's own name.
 */
export function redactCaptureResult(event: CaptureResult | null): CaptureResult | null {
  if (!event || event.event === "$snapshot") return null;
  const properties = redactTelemetry(event.properties);
  if (event.event === "$pageview") delete properties.title;
  return {
    ...event,
    properties,
    $set: redactTelemetry(event.$set),
    $set_once: redactTelemetry(event.$set_once),
  };
}

/**
 * PostHog `logs.beforeSend`. The PostHog project can switch on recording of
 * the browser's console, and those records never pass `before_send`. PostHog
 * adds the page's address afterwards to any record without one, so each gets
 * a clean one here.
 */
export function redactLogRecord(record: CaptureLogOptions): CaptureLogOptions {
  return redactTelemetry({
    ...record,
    attributes: { "url.full": location.href.split("#")[0], ...record.attributes },
  });
}

/**
 * Wraps an Axiom transport so nothing reaches it unscrubbed. At the
 * transport rather than as a formatter because `logger.raw` (the browser
 * proxy route, web vitals) skips formatters entirely.
 */
export function redactingTransport(inner: Transport): Transport {
  return {
    log: (logs) => inner.log(logs.map(redactTelemetry)),
    flush: () => inner.flush(),
    appendAxiomClient: (client) => inner.appendAxiomClient?.(client),
  };
}
