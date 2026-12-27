"use client";

import { useRef, useState } from "react";
import { useAction } from "convex/react";
import { motion } from "motion/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { STORES, type StoreSearchResult } from "@whirl/backend/convex/storeSearch/types";

import { orderErrorText } from "@/components/orders/order-errors";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { FesErrorNotice, FesSkeleton, WELL } from "./fes/fes-ui";
import type { PhaseRenderer } from "./phase-renderer";
import { PurchaseTurn } from "./purchase-request-review";
import { StoreSearchBox } from "./store-search-box";
import { joinWords, storeNames } from "./store-search-listings";
import { StoreProducts } from "./store-search-products";

/* A store search in the chat. When the person typed the words themselves the
   card arrives with products. When they didn't, it holds a search box instead
   and nothing is sent until they press Search; the server then saves the
   answers on this same card. */

export const renderStoreSearchPhase: PhaseRenderer = ({ phase, key, animate, messageId }) => {
  if (phase.pending) return <FesSkeleton key={key} rows={3} label="Searching the stores" />;
  if (phase.error) return <FesErrorNotice key={key} message={phase.error} />;
  if (!phase.fes) return null;
  return (
    <PurchaseTurn.Provider key={key} value={messageId ?? null}>
      <StoreSearchCard result={phase.fes as StoreSearchResult} animate={animate} messageId={messageId} />
    </PurchaseTurn.Provider>
  );
};

function StoreSearchCard({
  result: { input, output },
  animate,
  messageId,
}: {
  result: StoreSearchResult;
  animate: boolean;
  messageId?: string;
}) {
  const section = useRef<HTMLElement>(null);
  const [pressed, setPressed] = useState(false);
  const entrance = animate || pressed ? rise(0) : { initial: false as const };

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
      aria-label={`Store search: ${input.term}`}
      className="mb-2 w-full max-w-xl outline-none"
    >
      <motion.div key={output.status} {...entrance} className="flex flex-col gap-2">
        {output.status === "waiting" ? (
          <WaitingSearch
            messageId={messageId}
            term={input.term}
            notTyped={output.notTyped}
            onPress={() => setPressed(true)}
            onSearched={keepFocus}
          />
        ) : (
          <StoreProducts term={input.term} stores={output.stores} quantity={input.quantity} />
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
  const strangers =
    notTyped.length <= NAMED_WORDS ? joinWords(notTyped.map((word) => `“${word}”`), "or") : "some of these words";

  const run = async (words: string) => {
    onPress();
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
      <p className="text-[12.5px]/4 text-muted-foreground">
        {storeNames(STORES)} · {error ? "search not completed" : "not searched yet"}
      </p>
      <div className={cn(WELL, "flex flex-col gap-3 p-3.5")}>
        <p className="text-[13.5px]/5 [overflow-wrap:anywhere]">
          You didn&apos;t type {strangers} in this chat, so check the search before it&apos;s sent.
        </p>
        <StoreSearchBox initialTerm={term} busy={busy} error={error} onSearch={(words) => void run(words)} />
      </div>
      <p className="text-[12px]/4 text-muted-foreground">
        Pressing Search sends only the words in the box, through Zinc, which searches the stores.
      </p>
    </>
  );
}
