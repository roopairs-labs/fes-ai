import { cleanWords, COMPOSIO_MULTI_EXECUTE_TOOL } from "../agentKit/plainWords";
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
   that it didn't run only when the answer shows that. An app that reports an
   error may have done part of it, so for anything else we can't tell. */

/** HTTP answers that turn a request down, apart from the ones about time. */
const turnsDown = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 499;

/** The same, from answers that carry no status: Google's codes, MCP's own for a
 *  request it couldn't use, and a status that is only in the text. */
const TURNED_DOWN_CODES =
  /^(?:INVALID_ARGUMENT|PERMISSION_DENIED|NOT_FOUND|UNAUTHENTICATED|UNAUTHORIZED|FORBIDDEN|FAILED_PRECONDITION|RESOURCE_EXHAUSTED|-32700|-3260[0-2])$/;
const TURNED_DOWN_TEXT = /\bMCP error -(?:32700|3260[0-2])\b|\b4(?!08|99)\d\d Client Error\b/i;

/** Whether this failure shows that the call did nothing. */
function didNotRun(failure: McpFailureDiagnostic): boolean {
  if (isExplained(failure) || isSignInExpired(failure)) return true;
  const { status, code = "", reason } = failure;
  if (status !== undefined) return turnsDown(status);
  return TURNED_DOWN_CODES.test(code) || TURNED_DOWN_TEXT.test(reason);
}

/** A Composio batch's answer (docs.composio.dev, meta tool multi_execute_tool).
 *  An action that failed has an `error`, or a `response` that says so. */
type Batch = { results?: unknown; error_count?: unknown };
type Item = { successful?: unknown; error?: unknown; response?: { successful?: unknown } };

export type BatchResults = { worked: number; failed: number };

/** How many actions in a Composio batch worked and how many didn't, or null
 *  for any other call. */
export function batchResults(tool: string, answer: string): BatchResults | null {
  if (tool !== COMPOSIO_MULTI_EXECUTE_TOOL) return null;
  try {
    const { results, error_count } = (JSON.parse(answer) as { data?: Batch }).data ?? {};
    if (!Array.isArray(results) || results.length === 0) return null;
    const said = typeof error_count === "number" ? Math.min(error_count, results.length) : 0;
    const seen = (results as (Item | null)[]).filter(
      (item) => item?.successful === false || item?.response?.successful === false || Boolean(item?.error),
    ).length;
    const failed = Math.max(said, seen);
    return { worked: results.length - failed, failed };
  } catch {
    return null;
  }
}

export const signInAgain = (app: string) =>
  `${app} needs you to sign in again. Reconnect it on the Integrations page, then ask again.`;

const MAX_REASON_CHARS = 200;
/** Code, links and bare statuses: nothing a person can use. */
const NOT_PLAIN = /[{}[\]<>\\]|https?:|\b[45]\d\d (?:Client|Server) Error\b|\bMCP error\b|^[A-Z0-9_.:-]+$/i;

/** Why it didn't work, for the person: the app's own sentence, in quotes, when
 *  it gave one that reads like one. */
function reasonForCard(app: string, failure: McpFailureDiagnostic): string {
  if (isSignInExpired(failure)) return signInAgain(app);
  if (isMissingPermission(failure)) {
    return `FES AI wasn't given the permission this needs. Choose Sign in again in ${app}'s menu on the Integrations page, then ask again.`;
  }
  const { status, reason } = failure;
  if (isExplained(failure)) return reason;
  const words = cleanWords(reason, MAX_REASON_CHARS);
  if (words && !NO_REASON_GIVEN.test(reason) && !NOT_PLAIN.test(words)) return `${app} says: “${words}”`;
  if (status === 403) return `${app} says you're not allowed to do this.`;
  if (status === 404) return `${app} couldn't find what this asked for.`;
  if (status === 429) return `${app} is too busy. Ask again in a moment.`;
  return didNotRun(failure) ? `${app} turned it down.` : `${app} answered with an error.`;
}

const DID_NOT_RUN_GUIDANCE =
  "The approved action did not run. Tell the user so in one short sentence, with the app's reason in plain words and no error codes. Don't call it again in this reply: another try needs the user to ask for it, and a new approval.";
const CANNOT_TELL_GUIDANCE =
  "The outcome may be unknown: nothing shows whether the approved action ran. Say that in one short sentence, never that it worked or that it didn't, and ask the user to check the app before trying again. Do not run it again in this reply, and don't say that trying again is safe.";
export const PARTLY_RAN_GUIDANCE =
  "Some of the approved actions did not work. Tell the user in plain words which did and which didn't, from the answer above. Don't call any of them again in this reply: another try needs the user to ask for it, and a new approval.";

/** What the card says about an approved call that failed, and what the model
 *  reads about it. */
export function approvedCallFailure(
  app: string,
  failure: McpFailureDiagnostic,
  how: "never sent" | "no answer" | "answered" = "answered",
): { outcome: McpCallOutcome; forModel: McpFailureDiagnostic } {
  const unclear = how === "no answer" || (how === "answered" && !didNotRun(failure));
  const explained = isExplained(failure) || isSignInExpired(failure);
  const guidance = unclear ? CANNOT_TELL_GUIDANCE : DID_NOT_RUN_GUIDANCE;
  const reason =
    how === "never sent" && !explained ? `FES AI couldn't reach ${app}.` : reasonForCard(app, failure);
  return {
    outcome: {
      ok: false,
      ...(unclear ? { delivery: "unknown" as const } : {}),
      // With no answer there is nothing from the app to pass on.
      ...(how === "no answer" ? {} : { reason }),
    },
    forModel: createMcpFailureDiagnostic({
      ...failure,
      retrySafe: false,
      retryGuidance: explained ? `${DID_NOT_RUN_GUIDANCE} ${failure.retry.guidance}` : guidance,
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
