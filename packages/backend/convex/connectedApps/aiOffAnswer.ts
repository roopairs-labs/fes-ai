import {
  createMcpFailureDiagnostic,
  diagnosticFromHttpResponse,
  McpFailureError,
  type McpFailureDiagnostic,
  readErrorBody,
} from "../inference/mcpDiagnostics";
import { TokenRequestError } from "../inference/mcpOAuth";
import { AI_OFF, aiOffSentence, hasAiOffCode, parseObject } from "./aiOff";
import { connectedAppFor } from "./config";

/** The app refused because its AI access is turned off, so it did nothing. */
export class McpAiOffError extends McpFailureError {
  constructor(operation: string, app?: string) {
    super(aiOffFailure(operation, app));
    this.name = "McpAiOffError";
  }
}

export const isAiOff = ({ code }: McpFailureDiagnostic): boolean => code === AI_OFF;

function aiOffFailure(operation: string, app = "this app"): McpFailureDiagnostic {
  return createMcpFailureDiagnostic({
    operation,
    code: AI_OFF,
    reason: aiOffSentence(app),
    retrySafe: false,
    retryGuidance: `This request did nothing in ${app}, and ${app} can't be used again in this reply, so don't call it again. The user sees this under your reply: "${aiOffSentence(app)}" Don't repeat that. Say in one short sentence that you couldn't use ${app}, and answer the rest of the question without it. Don't suggest trying again, reconnecting or signing in.`,
  });
}

/** Whether a refusal is the one the app's entry in FES_CONNECTED_APPS describes. */
export function saysAiOff(url: string, refusals: unknown[]): boolean {
  const rule = connectedAppFor(url)?.aiOff;
  return rule !== undefined && refusals.some((refusal) => hasAiOffCode(rule, refusal));
}

export function throwIfAiOff(url: string, operation: string, refusal: unknown): void {
  if (saysAiOff(url, [refusal])) throw new McpAiOffError(operation);
}

/** Whether a sign-in wasn't renewed because AI is turned off in the app, so the
 *  sign-in itself may still be good. An answer that also says `invalid_grant`,
 *  with any status, is about the sign-in and never counts. */
export const renewalSaysAiOff = (url: string, error: unknown): boolean =>
  error instanceof TokenRequestError &&
  (error.answer as { error?: unknown } | undefined)?.error !== "invalid_grant" &&
  saysAiOff(url, [error.answer]);

/** Whether the app cut a call off and says it can't tell if it ran. Its code for
 *  AI being off then doesn't mean that nothing happened. */
export const saysCutOff = (...answers: unknown[]): boolean =>
  answers.some((answer) => {
    const body = typeof answer === "string" ? parseObject(answer) : answer;
    return (body as { outcome?: unknown } | null | undefined)?.outcome === "unknown";
  });

/** What went wrong with a request that got an HTTP error. Throws McpAiOffError
 *  when that is AI being off. */
export async function httpFailure(url: string, operation: string, response: Response): Promise<McpFailureDiagnostic> {
  const body = await readErrorBody(response);
  throwIfAiOff(url, operation, body);
  return diagnosticFromHttpResponse(operation, response, body);
}

/** What the model reads after an answer that also shows some of the work done. */
export const aiOffFromHere = (app: string) =>
  `${app} also says that AI has been turned off there, so don't call it again in this reply. Tell the user: "${aiOffSentence(app)}"`;
