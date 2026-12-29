import { createMcpFailureDiagnostic, McpFailureError, type McpFailureDiagnostic } from "../inference/mcpDiagnostics";
import { readTextCapped } from "../inference/urlSafety";
import { AI_OFF, aiOffSentence, hasAiOffCode } from "./aiOff";
import { connectedAppFor } from "./config";

const MAX_BODY_BYTES = 64 * 1024;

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
    retryGuidance: `Nothing was done in ${app}, and it can't be used again in this reply, so don't call it again. The user sees this under your reply: "${aiOffSentence(app)}" Don't repeat that. Say in one short sentence that you couldn't use ${app}, and answer the rest of the question without it. Don't suggest trying again, reconnecting or signing in.`,
  });
}

/** Throws McpAiOffError when this refusal is the one the app's entry in
 *  FES_CONNECTED_APPS describes. */
export function throwIfAiOff(url: string, operation: string, refusals: unknown[]): void {
  const rule = connectedAppFor(url)?.aiOff;
  if (rule && refusals.some((refusal) => hasAiOffCode(rule, refusal))) throw new McpAiOffError(operation);
}

/** The same for an HTTP error. Leaves the response's own body unread. */
export async function throwIfAiOffResponse(url: string, operation: string, response: Response): Promise<void> {
  if (response.ok || !connectedAppFor(url)?.aiOff) return;
  const body = await readTextCapped(response.clone(), MAX_BODY_BYTES).catch(() => "");
  throwIfAiOff(url, operation, [body]);
}
