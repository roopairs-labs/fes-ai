import { readTextCapped, ResponseTooLargeError } from "../inference/urlSafety";
import { callOutbound, OutboundTimeoutError } from "../outbound/call";
import { CONTRACT, misfit } from "./check";
import { brokenRule } from "./rules";
import { fesDataSwitchOn, type FesDataConfig } from "./config";
import { FesDataError, rateLimited, type FesDataErrorCode } from "./errors";
import { hasDotValue, requestUrl, type FesDataContractTool, type FesDataInput } from "./request";

/* A small client for FES Data. Every request checks the switch first, follows
   no redirect and reads no more than the contract allows. Every answer is held
   to the contract copied next to this file before anything else sees it. */

const TIMEOUT_MS = 8_000;
const VERSION_HEADER = "FES-Contract-Version";

export type FesDataIssue = { field: string; message: string };
export type FesDataCandidate = { id: string; label: string };

export type FesDataReply =
  | { kind: "found"; output: unknown }
  | { kind: "not_found" }
  | { kind: "ambiguous"; field: string; question: string; candidates: FesDataCandidate[] }
  | { kind: "invalid"; issues: FesDataIssue[] };

export type FesDataClient = {
  call(tool: FesDataContractTool, input: FesDataInput, stop?: AbortSignal): Promise<FesDataReply>;
};

type ErrorBody = {
  error: {
    code: keyof typeof CONTRACT.errors;
    retryAfterSeconds?: number;
    field?: string;
    question?: string;
    candidates?: FesDataCandidate[];
    issues?: FesDataIssue[];
  };
};

export function createFesDataClient(
  config: FesDataConfig,
  { fetch: doFetch = fetch, timeoutMs = TIMEOUT_MS }: { fetch?: typeof fetch; timeoutMs?: number } = {},
): FesDataClient {
  return {
    async call(tool, input, stop) {
      if (!fesDataSwitchOn()) throw new FesDataError("off");
      const problem = hasDotValue(input) ? "value: not a number or name" : misfit(`${tool}_input`, input);
      if (problem) return { kind: "invalid", issues: [{ field: "input", message: problem }] };

      const url = requestUrl(config.baseUrl, tool, input);
      try {
        return await callOutbound(
          "FES Data",
          async (signal) => {
            const response = await doFetch(url, {
              method: "GET",
              headers: { Accept: "application/json", Authorization: `Bearer ${config.key}` },
              redirect: "manual",
              signal,
            });
            return readReply(tool, response, config.key);
          },
          { timeoutMs, signal: stop },
        );
      } catch (error) {
        if (stop?.aborted) throw error;
        throw explain(tool, error);
      }
    },
  };
}

async function readReply(tool: FesDataContractTool, response: Response, key: string): Promise<FesDataReply> {
  const { status } = response;
  if (response.type === "opaqueredirect" || response.redirected || (status >= 300 && status < 400)) {
    throw refuse(tool, "redirect");
  }
  const text = await readTextCapped(response, CONTRACT.limits.responseBytes);
  if (response.headers.get(VERSION_HEADER) !== CONTRACT.version) throw refuse(tool, "version", `HTTP ${status}`);
  if (text.includes(key)) throw refuse(tool, "shape", "the answer repeats the key");

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw refuse(tool, "shape", `HTTP ${status}, not JSON`);
  }

  const problem =
    status === 200 ? (misfit(`${tool}_output`, body) ?? brokenRule(tool, body)) : misfit("ErrorBody", body);
  if (problem) throw refuse(tool, "shape", `HTTP ${status}, ${problem}`);
  return status === 200 ? { kind: "found", output: body } : readError(tool, status, body as ErrorBody);
}

function readError(tool: FesDataContractTool, status: number, { error }: ErrorBody): FesDataReply {
  if (CONTRACT.errors[error.code].status !== status) throw refuse(tool, "shape", `HTTP ${status}, ${error.code}`);
  switch (error.code) {
    case "NOT_FOUND":
      return { kind: "not_found" };
    case "AMBIGUOUS":
      return { kind: "ambiguous", field: error.field!, question: error.question!, candidates: error.candidates! };
    case "INVALID_REQUEST":
      return { kind: "invalid", issues: error.issues! };
    case "RATE_LIMITED":
      log(tool, "rate_limited");
      throw rateLimited(error.retryAfterSeconds!);
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      throw refuse(tool, "unauthorized", error.code);
    default:
      throw refuse(tool, "server", error.code);
  }
}

/** For the server log: the tool and what was wrong. Never the address or the key. */
function log(tool: string, code: FesDataErrorCode, detail?: string) {
  console.warn(`[fes-data] ${tool}: ${code}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
}

function refuse(tool: string, code: FesDataErrorCode, detail?: string): FesDataError {
  log(tool, code, detail);
  return new FesDataError(code);
}

/** A fetch or body read that failed. Its own message can carry the address. */
function explain(tool: string, error: unknown): FesDataError {
  if (error instanceof FesDataError) return error;
  if (error instanceof OutboundTimeoutError) return refuse(tool, "timeout");
  if (error instanceof ResponseTooLargeError) return refuse(tool, "too_large");
  return refuse(tool, "unreachable");
}
