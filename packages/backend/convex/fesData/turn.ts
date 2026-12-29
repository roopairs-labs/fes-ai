import type { Tool } from "ai";

import { internal } from "../_generated/api";
import { passesFireGuard } from "../inference/fireGuard";
import type { createMutationQueue } from "../inference/mutationQueue";
import type { ReplyAttempt } from "../inference/replyAttempt";
import type { MessagePhase } from "../validators";
import { fesDataConfig } from "./config";
import { FES_DATA_INSTRUCTIONS } from "./forModel";
import { FES_DATA_PHASE_KIND, isFesDataToolName } from "./names";
import { namesANumber, STORE_SEARCH_NOTE } from "./storeSearch";
import type { FesDataPhaseWrite } from "./tools";

/* Everything a chat turn needs from FES Data. With the switch off, or in an
   agent's chat, it is empty: no tool, no instruction, no card. The client and
   the contract are only loaded when it is on. */

export type FesDataTurn = {
  tools: Record<string, Tool>;
  instructions: string;
  /** The card to show while a call is being written, or null for another tool. */
  pendingPhase(toolName: string, toolCallId: string, contentOffset: number): MessagePhase | null;
  /** Added to the store search's description. */
  storeSearchNote: string;
  /** Whether a message is for get_offers, so the store search isn't forced on it. */
  leavesToOffers(message: string): boolean;
};

const OFF: FesDataTurn = {
  tools: {},
  instructions: "",
  pendingPhase: () => null,
  storeSearchNote: "",
  leavesToOffers: () => false,
};

export async function createFesDataTurn({
  isAgent,
  attempt,
  runMutation,
  said,
  contentOffset,
  isStopped,
}: {
  isAgent: boolean;
  attempt: ReplyAttempt;
  runMutation: ReturnType<typeof createMutationQueue>;
  said: readonly string[];
  contentOffset: () => number;
  isStopped: () => boolean;
}): Promise<FesDataTurn> {
  const config = isAgent ? null : fesDataConfig();
  if (!config) return OFF;
  const [{ createFesDataClient }, { createFesDataTools }] = await Promise.all([
    import("./client"),
    import("./tools"),
  ]);

  const onPhase = async (write: FesDataPhaseWrite) => {
    if (isStopped()) return;
    if ("skipped" in write) {
      await runMutation(internal.fes.phases.drop, { ...attempt, toolCallId: write.toolCallId });
      return;
    }
    await runMutation(internal.fesData.phases.finalize, {
      ...attempt,
      ...write,
      contentOffset: contentOffset(),
    });
  };

  return {
    tools: createFesDataTools({
      client: createFesDataClient(config),
      onPhase,
      /* A chat about smoke or fire gets no card that sends someone to a panel
         or back inside, the same rule as for the reply's own words. */
      mayShow: (words) => passesFireGuard(said, words),
    }),
    instructions: FES_DATA_INSTRUCTIONS,
    storeSearchNote: STORE_SEARCH_NOTE,
    leavesToOffers: namesANumber,
    pendingPhase: (toolName, toolCallId, offset) =>
      isFesDataToolName(toolName)
        ? { kind: FES_DATA_PHASE_KIND, contentOffset: offset, pending: true, toolCallId }
        : null,
  };
}
