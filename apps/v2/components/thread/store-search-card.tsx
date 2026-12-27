"use client";

import { useRef, useState } from "react";
import { useAction } from "convex/react";
import { motion } from "motion/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { joinWords } from "@whirl/backend/convex/storeSearch/listings";
import type { StoreSearchResult } from "@whirl/backend/convex/storeSearch/types";

import { orderErrorText } from "@/components/orders/order-errors";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { FesErrorNotice, FesSkeleton, WELL } from "./fes/fes-ui";
import type { PhaseRenderer } from "./phase-renderer";
import { PurchaseTurn } from "./purchase-request-review";
import { StoreSearchBox } from "./store-search-box";
import { SearchLine, SentNote } from "./store-search-list";
import { StoreProducts } from "./store-search-products";

/* A store search in the chat. When the person typed the words themselves, the
   words are on the card first and the products follow. When they didn't, it
   holds a search box instead and nothing is sent until they press Search; the
   server then saves the answers on this same card. */

export const renderStoreSearchPhase: PhaseRenderer = ({ phase, key, animate, messageId, messageTerminal }) => {
  if (phase.error) return <FesErrorNotice key={key} message={phase.error} />;
  if (!phase.pending && !phase.fes) return null;
  return (
    <PurchaseTurn.Provider key={key} value={messageId ?? null}>
      <StoreSearchCard
        result={phase.fes as StoreSearchResult | undefined}
        live={phase.pending === true || !messageTerminal}
        animate={animate}
        messageId={messageId}
      />
    </PurchaseTurn.Provider>
  );
};

function StoreSearchCard({
  result,
  live,
  animate,
  messageId,
}: {
  /** Undefined until the server has decided which words may go. */
  result: StoreSearchResult | undefined;
  /** The reply is still being written. */
  live: boolean;
  animate: boolean;
  messageId?: string;
}) {
  const section = useRef<HTMLElement>(null);
  const [pressed, setPressed] = useState(false);
  const entrance = animate || pressed ? rise(0) : { initial: false as const };
  const output = result?.output;
  const stage = output?.status === "waiting" ? "waiting" : output?.stores.length ? "answered" : live ? "searching" : "ended";

  /* The box that had focus is gone once the products arrive, so focus moves to
     the card, unless the person went on to something else, like the composer. */
  const keepFocus = () => {
    const active = document.activeElement;
    if (active === null || active === document.body || section.current?.contains(active)) {
      section.current?.focus({ preventScroll: true });
    }
  };

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={result ? `Store search: ${result.input.term}` : "Store search"}
      className="mb-2 w-full max-w-xl outline-none"
    >
      <motion.div key={stage} {...entrance} className="flex flex-col gap-2">
        {result?.output.status === "waiting" ? (
          <WaitingSearch
            messageId={messageId}
            term={result.input.term}
            notTyped={result.output.notTyped}
            onPress={() => setPressed(true)}
            onSearched={keepFocus}
          />
        ) : result?.output.stores.length ? (
          <StoreProducts term={result.input.term} stores={result.output.stores} quantity={result.input.quantity} />
        ) : (
          <>
            <SearchLine term={result?.input.term} outcome={live ? "searching" : "search not completed"} />
            {live ? (
              <FesSkeleton rows={3} label="Searching the stores" />
            ) : (
              <p className="text-[13.5px]/5">The reply ended before the stores answered. Ask again to search.</p>
            )}
            {result && <SentNote />}
          </>
        )}
      </motion.div>
    </section>
  );
}

const NAMED_WORDS = 3;

function WaitingSearch({
  messageId,
  term,
  notTyped,
  onPress,
  onSearched,
}: {
  messageId?: string;
  term: string;
  notTyped: readonly string[];
  onPress: () => void;
  onSearched: () => void;
}) {
  const search = useAction(api.storeSearch.fromCard);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The words last pressed, which the person may have changed. */
  const [asked, setAsked] = useState(term);
  const strangers = notTyped.filter((word) => asked.split(" ").includes(word));
  const named =
    strangers.length <= NAMED_WORDS ? joinWords(strangers.map((word) => `“${word}”`), "or") : "some of these words";

  const run = async (words: string) => {
    onPress();
    setAsked(words);
    setBusy(true);
    setError(null);
    try {
      await search({ messageId: messageId as Id<"messages">, waitingFor: term, term: words });
      onSearched();
    } catch (cause) {
      setError(orderErrorText(cause, "Couldn't search the stores. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SearchLine outcome={error ? "search not completed" : "not searched yet"} />
      <div className={cn(WELL, "flex flex-col gap-3 p-3.5")}>
        <p className="text-[13.5px]/5 [overflow-wrap:anywhere]">
          {strangers.length > 0
            ? `You didn't type ${named} in this chat, so check the search before it's sent.`
            : "Check the search before it's sent."}
        </p>
        <StoreSearchBox initialTerm={term} busy={busy} error={error} onSearch={(words) => void run(words)} />
      </div>
      <p className="text-[12px]/4 text-muted-foreground">
        Pressing Search sends only the words in the box, through Zinc, which searches the stores.
      </p>
    </>
  );
}
