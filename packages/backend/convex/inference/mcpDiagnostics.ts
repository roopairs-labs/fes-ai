import { AI_OFF } from "../connectedApps/aiOff";
import type { SkippedMcpServer } from "./mcpResolve";
import { readTextCapped } from "./urlSafety";

const MAX_REASON_LENGTH = 800;
const MAX_DETAIL_LENGTH = 300;
const MAX_REQUEST_ID_LENGTH = 200;
const MAX_VALIDATION_DETAILS = 12;
/** Error bodies are only mined for a reason, so 64 KiB is plenty. */
const MAX_ERROR_BODY_BYTES = 64 * 1024;

export type McpValidationDetail = {
  field?: string;
  message: string;
  code?: string;
};

export type McpFailureDiagnostic = {
  operation: string;
  stage?: string;
  integration?: string;
  status?: number;
  code?: string;
  reason: string;
  requestId?: string;
  validationDetails?: McpValidationDetail[];
  retry: {
    safe: boolean;
    guidance: string;
    afterSeconds?: number;
  };
};

type FailureOptions = {
  operation: string;
  stage?: string;
  integration?: string;
  status?: number;
  code?: string | number;
  reason?: string;
  requestId?: string;
  validationDetails?: McpValidationDetail[];
  retrySafe?: boolean;
  retryGuidance?: string;
  retryAfterSeconds?: number;
  requestWasSent?: boolean;
};

const SECRET_KEY_PATTERN =
  /(authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|cookie)/gi;
const SECRET_VALUE_PATTERN =
  /\b(bearer\s+)[a-z0-9._~+/-]+=*|([?&](?:access_token|api_key|key|token)=)[^&\s]+|\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/gi;

/** Keep provider diagnostics useful without echoing credentials or huge bodies. */
export function sanitizeMcpDiagnosticText(
  value: unknown,
  maxLength = MAX_DETAIL_LENGTH,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const redacted = value
    .replace(SECRET_VALUE_PATTERN, (_match, bearer, queryPrefix) =>
      bearer
        ? `${bearer}[redacted]`
        : queryPrefix
          ? `${queryPrefix}[redacted]`
          : "[redacted]",
    )
    .replace(
      new RegExp(
        `(["']?${SECRET_KEY_PATTERN.source}["']?\\s*[:=]\\s*)["']?[^\\s,"'}]+`,
        "gi",
      ),
      "$1[redacted]",
    )
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!redacted) return undefined;
  return redacted.slice(0, maxLength);
}

function finiteStatus(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const status = Math.trunc(value);
  return status >= 100 && status <= 599 ? status : undefined;
}

function scalarCode(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const code = sanitizeMcpDiagnosticText(String(value), 100);
  return code && code !== "[redacted]" ? code : undefined;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function defaultRetry(options: FailureOptions) {
  const { status, code, requestWasSent = true } = options;
  if (!requestWasSent) {
    return {
      safe: true,
      guidance:
        options.retryGuidance ??
        "Correct the request or connection, then retry; no provider action was sent.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      safe: false,
      guidance:
        options.retryGuidance ??
        "Reconnect the integration or fix its permissions before retrying.",
    };
  }
  if (status === 404 || status === 400 || status === 409 || status === 422) {
    return {
      safe: false,
      guidance:
        options.retryGuidance ??
        "Correct the identifier, range, state, or validation errors before retrying.",
    };
  }
  if (status === 429) {
    return {
      safe: true,
      guidance:
        options.retryGuidance ??
        "Retry after the provider's rate-limit window.",
    };
  }
  if (code === "TIMEOUT" || code === "CONNECTION_ERROR" || (status && status >= 500)) {
    return {
      safe: false,
      guidance:
        options.retryGuidance ??
        "The outcome may be unknown. Verify whether the action completed before retrying to avoid duplicates.",
    };
  }
  return {
    safe: options.retrySafe ?? false,
    guidance:
      options.retryGuidance ??
      "Review the reason and verify the provider state before retrying.",
  };
}

export function createMcpFailureDiagnostic(
  options: FailureOptions,
): McpFailureDiagnostic {
  const operation =
    sanitizeMcpDiagnosticText(options.operation, 160) ?? "integration tool";
  const rawReason = sanitizeMcpDiagnosticText(
    options.reason,
    MAX_REASON_LENGTH,
  );
  const reason =
    !rawReason || /^(failed|error|unknown error)$/i.test(rawReason)
      ? `The integration reported that ${operation} failed without a specific reason.`
      : rawReason;
  const status = finiteStatus(options.status);
  const code = scalarCode(options.code);
  const retry = defaultRetry({ ...options, status, code });
  const validationDetails = (options.validationDetails ?? [])
    .map((detail) => ({
      ...(sanitizeMcpDiagnosticText(detail.field, 160)
        ? { field: sanitizeMcpDiagnosticText(detail.field, 160) }
        : {}),
      message:
        sanitizeMcpDiagnosticText(detail.message, MAX_DETAIL_LENGTH) ??
        "Invalid value",
      ...(scalarCode(detail.code) ? { code: scalarCode(detail.code) } : {}),
    }))
    .slice(0, MAX_VALIDATION_DETAILS);

  return {
    operation,
    ...(sanitizeMcpDiagnosticText(options.stage, 100)
      ? { stage: sanitizeMcpDiagnosticText(options.stage, 100) }
      : {}),
    ...(sanitizeMcpDiagnosticText(options.integration, 160)
      ? { integration: sanitizeMcpDiagnosticText(options.integration, 160) }
      : {}),
    ...(status !== undefined ? { status } : {}),
    ...(code ? { code } : {}),
    reason,
    ...(sanitizeMcpDiagnosticText(options.requestId, MAX_REQUEST_ID_LENGTH)
      ? {
          requestId: sanitizeMcpDiagnosticText(
            options.requestId,
            MAX_REQUEST_ID_LENGTH,
          ),
        }
      : {}),
    ...(validationDetails.length > 0 ? { validationDetails } : {}),
    retry: {
      safe: options.retrySafe ?? retry.safe,
      guidance: retry.guidance,
      ...(options.retryAfterSeconds !== undefined
        ? { afterSeconds: Math.max(0, Math.ceil(options.retryAfterSeconds)) }
        : {}),
    },
  };
}

const SIGN_IN_EXPIRED = "SIGN_IN_EXPIRED";
const askToReconnect = (app: string) =>
  `Tell the user in one plain sentence, without error codes, that they need to sign in to ${app} again. They can press the Reconnect button under your reply, or reconnect ${app} on the Integrations page. It can't be used again in this reply.`;

/** What the model reads when an app stopped being usable during the reply. */
export const connectionGone = (name: string) => ({
  reason: `Not run: ${name} was disconnected, paused or changed while this reply was running.`,
  guidance: `Nothing more was sent to it, and it can't be used again in this reply. Tell the user they can check it on the Integrations page, then ask again. Don't tell them to approve anything.`,
});

/**
 * Why an integration the model named can't be used in this reply. One whose
 * sign-in failed is still connected. The model is told so, with what the user
 * can do about it, and never that it isn't connected.
 */
export function unusableIntegration({
  operation,
  integration,
  connected,
  skipped,
}: {
  operation: string;
  integration: string;
  /** Every connected integration, those left out included. */
  connected: string[];
  /** The one the model named, if it was left out. */
  skipped?: Exclude<SkippedMcpServer, { aiOff: true }>;
}): McpFailureDiagnostic {
  if (!skipped) {
    return createMcpFailureDiagnostic({
      operation,
      code: "INTEGRATION_NOT_CONNECTED",
      reason:
        connected.length > 0
          ? `No integration named "${integration}". Connected integrations: ${connected.map((name) => `"${name}"`).join(", ")}.`
          : "The user has no integrations connected.",
      retryGuidance:
        "Choose a connected integration or connect it before retrying; no provider request was sent.",
      requestWasSent: false,
    });
  }
  const { name } = skipped;
  if ("gone" in skipped) {
    const { reason, guidance } = connectionGone(name);
    return createMcpFailureDiagnostic({
      operation,
      code: "INTEGRATION_GONE",
      reason,
      retryGuidance: guidance,
      retrySafe: false,
      requestWasSent: false,
    });
  }
  const { signIn } = skipped;
  return createMcpFailureDiagnostic({
    operation,
    ...(signIn === "expired"
      ? {
          code: SIGN_IN_EXPIRED,
          reason: `${name} is connected, but its sign-in has expired.`,
          retryGuidance: `Nothing was sent to ${name}. ${askToReconnect(name)}`,
        }
      : {
          code: "SIGN_IN_NOT_RENEWED",
          reason: `${name} is connected, but its sign-in couldn't be renewed just now.`,
          retryGuidance: `Tell the user ${name} couldn't be used this time, and that asking again in a few minutes may work. They don't need to reconnect it. Nothing was sent to it, and it can't be used again in this reply.`,
        }),
    retrySafe: false,
    requestWasSent: false,
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function payloadCandidates(payload: unknown): unknown[] {
  const parsed = parseJsonText(payload);
  const candidates: unknown[] = [parsed];
  const root = asRecord(parsed);
  if (!root) return candidates;
  for (const key of [
    "error",
    "data",
    "structuredContent",
    "result",
    "response",
  ]) {
    if (root[key] !== undefined) candidates.push(parseJsonText(root[key]));
  }
  const content = root.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      const record = asRecord(block);
      if (record?.text !== undefined) {
        candidates.push(parseJsonText(record.text));
      }
    }
  }
  return candidates;
}

function findKnownValue(
  payload: unknown,
  keys: ReadonlySet<string>,
  depth = 0,
): unknown {
  if (depth > 5) return undefined;
  const record = asRecord(payload);
  if (!record) {
    if (Array.isArray(payload)) {
      for (const item of payload.slice(0, 20)) {
        const found = findKnownValue(item, keys, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(record)) {
    if (keys.has(key.toLowerCase()) && value !== undefined) return value;
  }
  for (const value of Object.values(record)) {
    const found = findKnownValue(value, keys, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findKnownValues(
  payload: unknown,
  keys: ReadonlySet<string>,
  depth = 0,
): unknown[] {
  if (depth > 5) return [];
  if (Array.isArray(payload)) {
    return payload
      .slice(0, 20)
      .flatMap((item) => findKnownValues(item, keys, depth + 1));
  }
  const record = asRecord(payload);
  if (!record) return [];
  const direct = Object.entries(record)
    .filter(([key, value]) => keys.has(key.toLowerCase()) && value !== undefined)
    .map(([, value]) => value);
  return [
    ...direct,
    ...Object.values(record).flatMap((value) =>
      findKnownValues(value, keys, depth + 1),
    ),
  ];
}

const REASON_KEYS = new Set([
  "message",
  "reason",
  "error_description",
  "userpresentablemessage",
  "detail",
]);
const REQUEST_ID_KEYS = new Set([
  "requestid",
  "request_id",
  "correlationid",
  "correlation_id",
  "traceid",
  "trace_id",
]);
const RETRYABLE_KEYS = new Set([
  "retryable",
  "isretryable",
  "safetoretry",
  "safe_to_retry",
]);
const RETRY_AFTER_KEYS = new Set([
  "retryafterseconds",
  "retry_after_seconds",
  "retryafter",
  "retry_after",
]);

function extractValidationDetails(payload: unknown): McpValidationDetail[] {
  const details: McpValidationDetail[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || details.length >= MAX_VALIDATION_DETAILS) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 30)) visit(item, depth + 1);
      return;
    }
    const record = asRecord(value);
    if (!record) return;
    const field = scalarCode(
      record.field ??
        record.fieldPath ??
        record.path ??
        record.parameter ??
        record.argument,
    );
    const message = sanitizeMcpDiagnosticText(
      record.description ?? record.message ?? record.reason,
      MAX_DETAIL_LENGTH,
    );
    if (message && (field || depth > 0)) {
      details.push({
        ...(field ? { field } : {}),
        message,
        ...(scalarCode(record.code) ? { code: scalarCode(record.code) } : {}),
      });
    }
    for (const [key, nested] of Object.entries(record)) {
      if (
        [
          "details",
          "errors",
          "fieldviolations",
          "validationerrors",
          "violations",
          "extensions",
        ].includes(key.toLowerCase())
      ) {
        visit(nested, depth + 1);
      }
    }
  };
  visit(payload, 0);
  return details;
}

export function diagnosticFromMcpPayload(
  operation: string,
  payload: unknown,
  fallbackReason?: string,
): McpFailureDiagnostic {
  const candidates = payloadCandidates(payload);
  const reasonValue = candidates
    .map((candidate) => findKnownValue(candidate, REASON_KEYS))
    .find((value) => typeof value === "string");
  const statusValue = candidates
    .flatMap((candidate) =>
      findKnownValues(
        candidate,
        new Set(["statuscode", "status_code", "httpstatus", "http_status"]),
      ),
    )
    .find((value) => finiteStatus(value) !== undefined);
  const codeValues = candidates.flatMap((candidate) =>
    findKnownValues(
        candidate,
        new Set(["code", "errorcode", "error_code", "status", "type"]),
      ),
  );
  // Providers commonly return both a numeric HTTP-ish code and a semantic
  // status (Google: 400 + INVALID_ARGUMENT). Preserve both when available.
  const rawCode =
    codeValues.find((value) => typeof value === "string") ??
    codeValues.find((value) => scalarCode(value) !== undefined);
  const numericCodeStatus = finiteStatus(rawCode);
  const numericStatus =
    finiteStatus(statusValue) ??
    codeValues.map(finiteStatus).find((value) => value !== undefined);
  const requestId = candidates
    .map((candidate) => findKnownValue(candidate, REQUEST_ID_KEYS))
    .find((value) => typeof value === "string");
  const retryable = candidates
    .map((candidate) => findKnownValue(candidate, RETRYABLE_KEYS))
    .find((value) => typeof value === "boolean");
  const retryAfter = candidates
    .map((candidate) => findKnownValue(candidate, RETRY_AFTER_KEYS))
    .find((value) => typeof value === "number" || typeof value === "string");
  const retryAfterSeconds =
    typeof retryAfter === "number"
      ? retryAfter
      : typeof retryAfter === "string"
        ? parseRetryAfter(retryAfter)
        : undefined;
  const validationDetails = candidates.flatMap(extractValidationDetails);

  return createMcpFailureDiagnostic({
    operation,
    status: numericStatus,
    code: numericCodeStatus ? undefined : rawCode as string | number | undefined,
    reason:
      sanitizeMcpDiagnosticText(reasonValue, MAX_REASON_LENGTH) ??
      sanitizeMcpDiagnosticText(fallbackReason, MAX_REASON_LENGTH),
    requestId:
      typeof requestId === "string" ? requestId : undefined,
    validationDetails,
    ...(typeof retryable === "boolean" ? { retrySafe: retryable } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  });
}

function headerRequestId(headers: Headers): string | undefined {
  for (const name of [
    "x-request-id",
    "request-id",
    "x-correlation-id",
    "correlation-id",
    "traceparent",
  ]) {
    const value = headers.get(name);
    if (value) return value;
  }
  return undefined;
}

/** An error's body, or nothing when it is too long or can't be read. It is only
 *  mined for a reason, so a huge one is never buffered. */
export const readErrorBody = (response: Response): Promise<string> =>
  readTextCapped(response, MAX_ERROR_BODY_BYTES).catch(() => "");

export async function diagnosticFromHttpResponse(
  operation: string,
  response: Response,
  body?: string,
): Promise<McpFailureDiagnostic> {
  const payload = parseJsonText(body ?? (await readErrorBody(response)));
  const fromPayload = diagnosticFromMcpPayload(
    operation,
    payload,
    `${operation} was rejected with HTTP ${response.status}.`,
  );
  const candidates = payloadCandidates(payload);
  const retryable = candidates
    .map((candidate) => findKnownValue(candidate, RETRYABLE_KEYS))
    .find((value) => typeof value === "boolean");
  const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
  return createMcpFailureDiagnostic({
    ...fromPayload,
    status: response.status,
    requestId: headerRequestId(response.headers) ?? fromPayload.requestId,
    // Recompute guidance from the final HTTP status. Only an explicit
    // provider retryability flag may override the status-based policy.
    ...(typeof retryable === "boolean" ? { retrySafe: retryable } : {}),
    retryAfterSeconds:
      retryAfterSeconds ?? fromPayload.retry.afterSeconds,
  });
}

export function diagnosticFromThrownError(
  operation: string,
  error: unknown,
): McpFailureDiagnostic {
  if (error instanceof McpFailureError) return error.diagnostic;
  const aborted =
    error instanceof DOMException
      ? error.name === "AbortError"
      : error instanceof Error && error.name === "AbortError";
  return createMcpFailureDiagnostic({
    operation,
    code: aborted ? "TIMEOUT" : "CONNECTION_ERROR",
    reason: aborted
      ? `The integration timed out while running ${operation}.`
      : error instanceof Error
        ? error.message
        : `The integration connection failed while running ${operation}.`,
    requestWasSent: true,
  });
}

export function withMcpIntegration(
  diagnostic: McpFailureDiagnostic,
  integration: string,
): McpFailureDiagnostic {
  return createMcpFailureDiagnostic({
    ...diagnostic,
    integration,
    retrySafe: diagnostic.retry.safe,
    retryGuidance: diagnostic.retry.guidance,
    retryAfterSeconds: diagnostic.retry.afterSeconds,
  });
}

/** Keep the user-requested tool as the operation while retaining MCP stage context. */
export function withMcpOperation(
  diagnostic: McpFailureDiagnostic,
  operation: string,
): McpFailureDiagnostic {
  if (diagnostic.operation === operation) return diagnostic;
  return createMcpFailureDiagnostic({
    ...diagnostic,
    operation,
    stage: diagnostic.stage ?? diagnostic.operation,
    retrySafe: diagnostic.retry.safe,
    retryGuidance: diagnostic.retry.guidance,
    retryAfterSeconds: diagnostic.retry.afterSeconds,
  });
}

export function formatMcpFailureDiagnostic(
  diagnostic: McpFailureDiagnostic,
): string {
  return JSON.stringify({ ok: false, error: diagnostic });
}

/** The failure in text that formatMcpFailureDiagnostic wrote. Undefined for
 *  other words, like a call that was held back. */
export function readMcpFailure(text: string): McpFailureDiagnostic | undefined {
  try {
    const failure = (JSON.parse(text) as { error?: McpFailureDiagnostic }).error;
    return failure?.reason ? failure : undefined;
  } catch {
    return undefined;
  }
}

/** What FES AI does before it can make a call: sign in, and ask for the tools. */
const GETTING_READY = new Set(["INTEGRATION_RESOLUTION_FAILED", "SIGN_IN_NOT_RENEWED"]);

/** Whether the app couldn't be reached, so the call itself was never made. */
export const isUnreached = ({ operation, code = "" }: McpFailureDiagnostic): boolean =>
  operation === "tools/list" || GETTING_READY.has(code);

const MISSING_PERMISSION = "MISSING_PERMISSION";

/** How Google, Microsoft and OAuth servers (RFC 6750) say that the sign-in
 *  works but doesn't cover this call. A file the person can't open is another
 *  matter: Google calls that insufficientFilePermissions. */
const PERMISSION_REFUSALS =
  /insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT|\binsufficientPermissions\b|\binsufficient permission\b|\binsufficient_scope\b|missing scope permissions|\bErrorAccessDenied\b/i;

/**
 * The same failure in plain words when the app refused it because the person
 * didn't give that permission. `answer` is what the app said, in full.
 */
export function explainMissingPermission(
  diagnostic: McpFailureDiagnostic,
  answer = "",
): McpFailureDiagnostic {
  if (!PERMISSION_REFUSALS.test(`${diagnostic.code} ${diagnostic.reason} ${answer}`)) {
    return diagnostic;
  }
  return createMcpFailureDiagnostic({
    ...diagnostic,
    code: MISSING_PERMISSION,
    reason: "FES AI wasn't given the permission this needs in this app.",
    validationDetails: undefined,
    retrySafe: false,
    retryGuidance:
      "Nothing was changed. Tell the user in plain words which permission is missing, and how to give it: open Integrations, choose Sign in again in the app's menu, and allow everything it asks for. The app's other tools still work. Don't try this one again in this reply.",
  });
}

const APP_CALLS_USED_UP = "APP_CALLS_USED_UP";

/** Composio's refusal once our plan's calls for the month, or the spend we
 *  allow, are used up (HTTP 402, codes 5508 to 5510 in
 *  github.com/ComposioHQ/composio, ts/packages/cli). */
const PLAN_REFUSALS =
  /\bMetering_(?:FreeAllowanceExhausted|SpendLimitReached|WalletBalanceExhausted)\b|reached the free tool call limit/i;
const PLAN_CODES = new Set(["5508", "5509", "5510"]);

/** The same failure in plain words when Composio refused it because FES AI has
 *  used up its calls. It has nothing to do with the app or the person's sign-in. */
function explainPlanLimit(diagnostic: McpFailureDiagnostic, answer: string): McpFailureDiagnostic {
  const { status, code = "", reason } = diagnostic;
  const refused = (status === 402 && PLAN_CODES.has(code)) || PLAN_REFUSALS.test(`${code} ${reason} ${answer}`);
  if (!refused) return diagnostic;
  return createMcpFailureDiagnostic({
    operation: diagnostic.operation,
    stage: diagnostic.stage,
    integration: diagnostic.integration,
    status: diagnostic.status,
    requestId: diagnostic.requestId,
    code: APP_CALLS_USED_UP,
    reason: "FES AI has used up its calls to connected apps for this month.",
    retrySafe: false,
    retryGuidance:
      "Nothing was sent to the app. Tell the user in plain words that FES AI has reached its monthly limit for connected apps, that it isn't their account or something they did, and that connected apps work again when the limit is raised or next month starts. Don't tell them to reconnect, and don't call a connected app again in this reply.",
  });
}

/** A refused call, in plain words when it's one of the refusals we know.
 *  `answer` is what came back, in full. Only Composio can say that our plan is
 *  used up: any other server that mentions a limit means its own. */
export function explainRefusal(
  diagnostic: McpFailureDiagnostic,
  { fromComposio, answer = "" }: { fromComposio: boolean; answer?: string },
): McpFailureDiagnostic {
  const explained = fromComposio ? explainPlanLimit(diagnostic, answer) : diagnostic;
  return explained === diagnostic ? explainMissingPermission(diagnostic, answer) : explained;
}

export const isMissingPermission = (diagnostic: McpFailureDiagnostic): boolean =>
  diagnostic.code === MISSING_PERMISSION;

/** Whether the failure mentions FES AI's own used-up plan. */
export const isPlanUsedUp = (diagnostic: McpFailureDiagnostic): boolean =>
  diagnostic.code === APP_CALLS_USED_UP;

/** Whether explainRefusal had words for this failure. */
export const isExplained = (diagnostic: McpFailureDiagnostic): boolean =>
  diagnostic.code === MISSING_PERMISSION || diagnostic.code === APP_CALLS_USED_UP || diagnostic.code === AI_OFF;

/** How an app or Composio says that the sign-in itself is over, for an answer
 *  that comes without a status. */
const SIGN_IN_REFUSALS =
  /\b401 (?:client error|unauthorized)\b|\bHTTP 401\b|\bUNAUTHENTICATED\b|\binvalid (?:authentication )?credentials\b|\binvalid_grant\b|\btoken has been expired or revoked\b/i;

/** The same failure in plain words when the app no longer takes the person's
 *  sign-in: it expired, or they took it back at the app. */
export function explainExpiredSignIn(diagnostic: McpFailureDiagnostic): McpFailureDiagnostic {
  const { status, code = "", reason } = diagnostic;
  if (isExplained(diagnostic)) return diagnostic;
  const refused =
    status === undefined ? SIGN_IN_REFUSALS.test(`${code} ${reason}`) : status === 401;
  if (!refused) return diagnostic;
  return createMcpFailureDiagnostic({
    ...diagnostic,
    status: 401,
    code: SIGN_IN_EXPIRED,
    reason: "The user's sign-in has expired, or was taken back in the app.",
    validationDetails: undefined,
    retrySafe: false,
    retryGuidance: `Reconnect the integration before retrying; nothing was changed. ${askToReconnect("the app")}`,
  });
}

/** Whether only a new sign-in by the person fixes this. */
export const isSignInExpired = (diagnostic: McpFailureDiagnostic): boolean =>
  diagnostic.code === SIGN_IN_EXPIRED;

/**
 * Whether a failure means "the stored credential no longer works" rather than
 * "something went wrong once".
 *
 * The distinction matters because only this kind is worth telling the user
 * about: a rate limit or a flaky server fixes itself, an expired grant never
 * does until someone signs in again. Anything else stays quiet.
 */
export function isAuthFailure(diagnostic: McpFailureDiagnostic): boolean {
  // Signed in, just not for this, or it's FES AI's own plan that is used up.
  if (isExplained(diagnostic)) return false;
  const { status, code, operation, stage } = diagnostic;
  if (status === 401 || code === "UNAUTHORIZED") return true;
  // Said about one call, it's about what the call asked for, like a file that
  // isn't shared with the person.
  const connecting = operation === "tools/list" || stage !== undefined;
  return connecting && (status === 403 || code === "FORBIDDEN");
}

/** Whether the app turned the sign-in itself down, and not only this request:
 *  HTTP 401, which is what MCP servers send for that. */
export const isRefusedSignIn = ({ status }: McpFailureDiagnostic): boolean => status === 401;

/** Failures whose reason is already a sentence for the person. */
const PLAIN_REASONS = new Set(["BAD_ADDRESS", "RESPONSE_TOO_LARGE", MISSING_PERMISSION, APP_CALLS_USED_UP, AI_OFF]);
/** JSON-RPC's code for a protocol version the server doesn't speak. */
const UNSUPPORTED_VERSION = "-32022";
/** Reasons written here because the server gave none. */
export const NO_REASON_GIVEN = /^The integration |^\S+ was rejected with HTTP \d+\.$/;

/**
 * A failed connection in words for the person whose server it is: what went
 * wrong and what to do next. The rest of a diagnostic is written for the model.
 */
export function describeMcpFailure(
  failure: McpFailureDiagnostic,
  {
    credential,
    ownUrl,
  }: {
    /** What the server was given to know the person by. */
    credential: "none" | "key" | "sign-in";
    /** Whether the person typed the URL, so they can also fix it. */
    ownUrl: boolean;
  },
): string {
  const { code = "", status = 0, reason } = failure;
  if (PLAIN_REASONS.has(code)) return reason;
  if (isAuthFailure(failure)) {
    return {
      none: "This server needs a key or a sign-in. Add your key as a header, or add the server with OAuth.",
      key: "The server refused your key. Enter it again, or use a new one.",
      "sign-in": "The server refused this sign-in. Connect it again.",
    }[credential];
  }
  if (code === "TIMEOUT" || status === 408) {
    return "The server took too long to answer. Try again in a moment.";
  }
  if (status === 429) return "The server is too busy. Try again in a moment.";
  if (status >= 500) return "The server had a problem. Try again in a moment.";
  if (code === "CONNECTION_ERROR") {
    return ownUrl
      ? "Couldn't reach the server. Check its URL, or try again in a moment."
      : "Couldn't reach the server. Try again in a moment.";
  }
  if (code === UNSUPPORTED_VERSION) {
    return "FES AI can't use this server yet. It needs a newer version of MCP.";
  }
  if (code === "NOT_MCP" || status === 404 || status === 405 || status === 410) {
    return ownUrl
      ? "There's no MCP server at this URL. Look for the right one in the service's docs."
      : "There's no MCP server at this app's address right now. Try again later.";
  }
  if (!NO_REASON_GIVEN.test(reason)) {
    return `The server turned FES AI down: ${reason.slice(0, 200)}`;
  }
  return `The server turned FES AI down${status ? ` (HTTP ${status})` : ""}.`;
}

export class McpFailureError extends Error {
  readonly diagnostic: McpFailureDiagnostic;

  constructor(diagnostic: McpFailureDiagnostic) {
    super(diagnostic.reason);
    this.name = "McpFailureError";
    this.diagnostic = diagnostic;
  }
}
