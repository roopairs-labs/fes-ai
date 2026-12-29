import type { ModelMessage, Tool } from "ai";

/* What someone approved runs here, before the model writes a word. The model
   used to make the call again itself, and an approval only fits the exact call
   on its card: one reworded argument, and nothing ran. */

/** The call on the card this reply was started to run. */
export type ApprovedCall = {
  approvalId: string;
  integration: string;
  tool: string;
  /** The full arguments as JSON, as the card shows them. */
  arguments: string;
  partialApproval?: true;
};

/** Makes the call through the chat's own tool, so it passes the approval gate
 *  and every check a call from the model does. Returns what came of it, in the
 *  words that tool has for the model. Without the tool there are no apps in
 *  this reply, and nothing runs. */
export async function runApprovedCall(call: ApprovedCall, callTool: Tool["execute"]): Promise<string> {
  if (!callTool) {
    return "Not run: the user's apps can't be used in this reply, so nothing was sent. Tell the user in one short sentence.";
  }
  const { approvalId, integration, tool } = call;
  return String(
    await callTool(
      { integration, tool, arguments: call.arguments },
      { toolCallId: `approved:${approvalId}`, messages: [], context: undefined },
    ),
  );
}

/** The chat with what came of the approved call at its end. It is text, not a
 *  tool call the model never made: some providers refuse one of those. */
export function withApprovedResult(messages: ModelMessage[], call: ApprovedCall, result: string): ModelMessage[] {
  const text = [
    "<approved_action>",
    call.partialApproval
      ? `FES AI handled the selected fields for "${call.tool}" on ${call.integration}. The saved approval outcome below is authoritative. State only the confirmed changes, say which fields were not approved, and do not call the app again.`
      : `FES AI makes an approved call itself, before the reply. This is what came of "${call.tool}" on ${call.integration} with arguments ${call.arguments}. Go by it in your reply, and don't make that call again, reworded or not.`,
    result,
    "</approved_action>",
  ].join("\n");
  const last = messages.at(-1);
  if (last?.role !== "user") return [...messages, { role: "user", content: text }];
  const parts = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
  return [...messages.slice(0, -1), { ...last, content: [...parts, { type: "text", text }] }];
}
