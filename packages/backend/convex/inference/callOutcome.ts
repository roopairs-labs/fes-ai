import { cleanWords, COMPOSIO_MULTI_EXECUTE_TOOL, describeGatedCall } from "../agentKit/plainWords";
import type { McpCallOutcome } from "./mcp";
import {
  createMcpFailureDiagnostic,
  isExplained,
  isMissingPermission,
  isSignInExpired,
  type McpFailureDiagnostic,
  NO_REASON_GIVEN,
} from "./mcpDiagnostics";

/* What became of an approved call the app didn't simply do. The card may say
   that it didn't run only when something speaks for the whole call: it was
   never sent, the request itself was turned down, or its tool can only read. A
   code or a phrase in an answer can be about one step of work that was partly
   done, also in Composio's. It explains what went wrong, but it is no evidence
   that nothing happened. */

/** HTTP answers that turn a whole request down. Not 408, 409 and 424, which can
 *  follow work that was started. */
const TURNED_DOWN = new Set([400, 401, 402, 403, 404, 405, 406, 410, 412, 413, 415, 422, 429]);
export const isTurnedDown = (status: unknown) => typeof status === "number" && TURNED_DOWN.has(status);

/** JSON-RPC's errors for a request it couldn't read, find or use. Any other code
 *  can come from a tool that was already at work. */
const NOT_ACCEPTED = new Set([-32700, -32600, -32601, -32602]);
export const isNotAccepted = (code: unknown) => typeof code === "number" && NOT_ACCEPTED.has(code);

const parsed = (text: unknown): unknown => {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Composio's own refusal once FES AI's calls are used up (HTTP 402 in its API
 *  reference), as the whole answer or in its `error`. It comes before any app
 *  is asked. */
export function isOutOfCalls(answer: string): boolean {
  const { error } = (parsed(answer) ?? {}) as { error?: unknown };
  const body = (typeof error === "string" ? parsed(error) : { error }) as
    | { error?: { status?: unknown; slug?: unknown } }
    | null
    | undefined;
  const { status, slug } = body?.error ?? {};
  return status === 402 && typeof slug === "string" && slug.startsWith("Metering_");
}

/** Whether we vouch that this call can't send, change or delete anything. */
export const onlyReads = (server: { name: string; preset?: string }, tool: string, args: string | undefined) =>
  describeGatedCall(server, tool, args).wording.every((wording) => wording === "reads");

/** A Composio batch's answer (docs.composio.dev, meta tool multi_execute_tool).
 *  An action that failed has an `error`, or a `response` that says so. */
type Batch = { results?: unknown; error_count?: unknown };
type Item = { successful?: unknown; error?: unknown; response?: { successful?: unknown } };

export type BatchResults = { worked: number; failed: number };

/** How many actions in a Composio batch worked and how many didn't, or null
 *  for any other call. */
export function batchResults(tool: string, answer: string): BatchResults | null {
  if (tool !== COMPOSIO_MULTI_EXECUTE_TOOL) return null;
  const { results, error_count } = (parsed(answer) as { data?: Batch } | null | undefined)?.data ?? {};
  if (!Array.isArray(results) || results.length === 0) return null;
  const said = typeof error_count === "number" ? Math.min(error_count, results.length) : 0;
  const seen = (results as (Item | null)[]).filter(
    (item) => item?.successful === false || item?.response?.successful === false || Boolean(item?.error),
  ).length;
  const failed = Math.max(said, seen);
  return { worked: results.length - failed, failed };
}

export const signInAgain = (app: string) =>
  `${app} needs you to sign in again. Reconnect it on the Integrations page, then ask again.`;

const MAX_REASON_CHARS = 200;
/** Code, links and bare statuses: nothing a person can use. */
const NOT_PLAIN = /[{}[\]<>\\]|https?:|\b[45]\d\d (?:Client|Server) Error\b|\bMCP error\b|^[A-Z0-9_.:-]+$/i;

/** Why it didn't work, for the person: the app's own sentence, in quotes, when
 *  it gave one that reads like one. Only words: whether the call ran is decided
 *  elsewhere. */
function reasonForCard(app: string, failure: McpFailureDiagnostic, ran: "no" | "unknown"): string {
  if (isSignInExpired(failure)) return signInAgain(app);
  if (isMissingPermission(failure)) {
    return `FES AI wasn't given the permission this needs. Choose Sign in again in ${app}'s menu on the Integrations page, then ask again.`;
  }
  const { status, reason } = failure;
  if (isExplained(failure)) return reason;
  const words = cleanWords(reason, MAX_REASON_CHARS);
  if (words && !NO_REASON_GIVEN.test(reason) && !NOT_PLAIN.test(words)) return `${app} says: “${words}”`;
  if (ran === "unknown" || !isTurnedDown(status)) return `${app} answered with an error.`;
  if (status === 403) return `${app} says you're not allowed to do this.`;
  if (status === 404) return `${app} couldn't find what this asked for.`;
  if (status === 429) return `${app} is too busy. Ask again in a moment.`;
  return `${app} turned it down.`;
}

const DID_NOT_RUN_GUIDANCE =
  "The approved action did not run. Tell the user so in one short sentence, with the app's reason in plain words and no error codes. Don't call it again in this reply: another try needs the user to ask for it, and a new approval.";
const CANNOT_TELL_GUIDANCE =
  "The outcome may be unknown: nothing shows whether the approved action ran. Say that in one short sentence, never that it worked or that it didn't, and ask the user to check the app before trying again. Do not run it again in this reply, and don't say that trying again is safe.";
/** How to put it right, for a failure we know, without a word on what ran. */
function advice(failure: McpFailureDiagnostic): string {
  if (isSignInExpired(failure)) {
    return " The app also says that the user's sign-in has expired. They can press the Reconnect button under your reply.";
  }
  return isMissingPermission(failure)
    ? " The app also says that a permission is missing. The user can choose Sign in again in the app's menu on the Integrations page, and allow everything it asks for."
    : "";
}
export const PARTLY_RAN_GUIDANCE =
  "Some of the approved actions did not work. Tell the user in plain words which did and which didn't, from the answer above. Don't call any of them again in this reply: another try needs the user to ask for it, and a new approval.";

/** What shows whether a call that failed ran: it never left, all of it was
 *  turned down or it could only read, it was answered with some error, or it
 *  got no answer. */
export type FailedCall = "never sent" | "did nothing" | "answered" | "no answer";

/** What the card says about an approved call that failed, and what the model
 *  reads about it. */
export function approvedCallFailure(
  app: string,
  failure: McpFailureDiagnostic,
  how: FailedCall,
): { outcome: McpCallOutcome; forModel: McpFailureDiagnostic } {
  const ran = how === "never sent" || how === "did nothing" ? "no" : "unknown";
  const explained = isExplained(failure) || isSignInExpired(failure);
  const reason =
    how === "never sent" && !explained ? `FES AI couldn't reach ${app}.` : reasonForCard(app, failure, ran);
  const didNotRun = explained ? `${DID_NOT_RUN_GUIDANCE} ${failure.retry.guidance}` : DID_NOT_RUN_GUIDANCE;
  return {
    outcome: {
      ok: false,
      ...(ran === "unknown" ? { delivery: "unknown" as const } : {}),
      // With no answer there is nothing from the app to pass on.
      ...(how === "no answer" ? {} : { reason }),
    },
    forModel: createMcpFailureDiagnostic({
      ...failure,
      retrySafe: false,
      // The advice for an explained failure says that nothing was changed.
      retryGuidance: ran === "unknown" ? `${CANNOT_TELL_GUIDANCE}${advice(failure)}` : didNotRun,
      retryAfterSeconds: failure.retry.afterSeconds,
    }),
  };
}

/** What the card says about a batch in which some actions didn't work. */
export const batchOutcome = ({ worked, failed }: BatchResults): McpCallOutcome => ({
  ok: false,
  delivery: "unknown",
  reason: worked > 0 ? `${failed} of the ${worked + failed} actions didn't work.` : "None of the actions worked.",
});
