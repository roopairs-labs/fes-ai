import { api, internal } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";

const OF_THE_CALLER = { ownOnly: ["userId"] };
const quotesAcme = (answer: unknown) => JSON.stringify(answer).includes("says acme.");

/** Searching what was said in chats: the search window, and the assistant looking back. */
export const search = defineArea({
  files: ["historySearch"],

  // The other areas' chats are what there is to find.
  seed: async () => ({}),

  cases: (on) => [
    on.query(api.historySearch.deepSearch, () => ({ query: "reads 50F" })),
    on.query(internal.historySearch.searchMessages, (side) => ({ userId: side.me.userId, query: "reads 50F" }), {
      ...OF_THE_CALLER, acmeGets: quotesAcme,
    }),
    on.query(
      internal.historySearch.searchMessages,
      (side) => ({ userId: side.me.userId, query: "reads 50F", excludeThreadId: side.thread }),
      { ...OF_THE_CALLER, when: "outside this chat", acmeGets: quotesAcme },
    ),
    on.query(internal.historySearch.resolveThreadTitles, (side) => ({ userId: side.me.userId, threadIds: [side.thread] }), {
      ...OF_THE_CALLER, acmeGets: (answer) => JSON.stringify(answer).includes("Acme owner"),
    }),
  ],
});
