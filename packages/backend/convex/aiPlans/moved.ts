import type { Doc } from "../_generated/dataModel";

/* What the rest of the app needs to know about a reply that moved off a plan or
   key that had run out (runOut.ts). The move is for that run only, so anything
   that follows from the reply starts again from what was sent. */

type Reply = Pick<Doc<"messages">, "model" | "ownKey" | "companyKey" | "switched">;

/** A reply with the model and key it was sent with. */
export function asSent<Row extends Reply>(reply: Row): Row {
  if (!reply.switched) return reply;
  const { model, ownKey, companyKey } = reply.switched.sent;
  return { ...reply, model, ownKey, companyKey };
}

/** Whether this is a run the reply has since moved off. A Stop pressed on one
 *  still means stop. */
export const isMovedRun = (reply: Pick<Reply, "switched">, streamId: string | undefined) =>
  streamId !== undefined && (reply.switched?.replaced.includes(streamId) ?? false);

/** What the chat's owner is shown under the reply. */
export function shownSwitch({ switched }: Pick<Reply, "switched">) {
  if (!switched) return undefined;
  const { ranOut, to, sent } = switched;
  return { ranOut, to, picked: sent.model };
}

/** A copy of the reply keeps its note. It has no runs of its own to stop. */
export const copiedSwitch = ({ switched }: Pick<Reply, "switched">) =>
  switched && { ...switched, replaced: [] };
