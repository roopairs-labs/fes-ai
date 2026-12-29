import { answer, fact, link, unknown } from "./facts";
import type { FesDataOffer, FesDataSheet } from "./types";
import type { GetOffersOutput, Offer } from "./wire";
import { known, money, part } from "./words";

type Body = Omit<FesDataSheet, "tool">;

function offer(found: Offer): FesDataOffer {
  const listing = {
    seller: found.seller.name,
    condition: known(found.condition),
    url: link(found.url),
    seenAt: found.seenAt,
  };
  if (found.freshness === "current") {
    return {
      ...listing,
      staleAfter: found.staleAfter,
      price: answer(found.price, money),
      availability: answer(found.availability, known),
    };
  }
  const { lastSeen, price, availability } = found;
  return {
    ...listing,
    staleAfter: null,
    price: lastSeen.price ? fact(money(lastSeen.price), price) : unknown(price.reason),
    availability: lastSeen.availability ? fact(known(lastSeen.availability), availability) : unknown(availability.reason),
  };
}

export function getOffers(output: GetOffersOutput): Body {
  return {
    heading: `Offers for ${part(output.part)}`,
    ref: output.part.id,
    sections: [],
    offers: output.offers.map(offer),
    notes: output.notes,
  };
}
