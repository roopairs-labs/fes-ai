"use client";

import { offerIsCurrent } from "@whirl/backend/convex/fesData/freshness";
import type { FesDataAnswer, FesDataOffer } from "@whirl/backend/convex/fesData/sheet/types";

import { cn } from "@/lib/utils";
import { WELL } from "../fes/fes-ui";
import { Answer } from "./answer";
import { formatDay } from "./dates";
import { ExternalLink } from "./source-line";
import { useNow } from "./use-now";

/* A figure is shown as current only while it is (freshness.ts). After that it
   carries the day it was seen and says it may have changed. */
function Figure({
  name,
  answer,
  current,
  seenAt,
}: {
  name: "Price" | "Stock";
  answer: FesDataAnswer;
  current: boolean;
  seenAt: string;
}) {
  if (!current && answer.certainty === "confirmed") {
    return (
      <p className="text-[12.5px]/5 break-words text-muted-foreground">
        {name} on {formatDay(seenAt)}: {answer.text}. It may have changed.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-[12px]/4 text-muted-foreground">{name}</p>
      <Answer answer={answer} />
    </div>
  );
}

export function Offers({ offers }: { offers: FesDataOffer[] }) {
  const now = useNow(offers.map((offer) => offer.staleAfter));
  return (
    <ul className={cn(WELL, "flex flex-col divide-y divide-border/60 px-4")}>
      {offers.map((offer, index) => {
        const current = offerIsCurrent(offer.staleAfter, now);
        /* An old value carries its own day below. A current one doesn't, and
           nor does anything that isn't a value, so the offer says it. */
        const dayNeeded = current || [offer.price, offer.availability].some(({ certainty }) => certainty !== "confirmed");
        return (
          <li key={index} className="flex flex-col gap-2 py-3.5">
            <p className="text-[13px]/5 break-words">
              <span className="font-medium">
                {offer.url ? <ExternalLink url={offer.url}>{offer.seller}</ExternalLink> : offer.seller}
              </span>
              <span className="text-muted-foreground"> · {offer.condition}</span>
            </p>
            {dayNeeded && (
              <p className="text-[12.5px]/5 text-muted-foreground">
                Seen {formatDay(offer.seenAt)}.{!current && " It may have changed since."}
              </p>
            )}
            <Figure name="Price" answer={offer.price} current={current} seenAt={offer.seenAt} />
            <Figure name="Stock" answer={offer.availability} current={current} seenAt={offer.seenAt} />
          </li>
        );
      })}
    </ul>
  );
}
