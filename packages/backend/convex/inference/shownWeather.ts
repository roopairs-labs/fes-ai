import type { Doc } from "../_generated/dataModel";

/** A weather card in the chat: where it's for, and the first day on it. */
export type ShownWeather = {
  place?: string;
  latitude?: number;
  longitude?: number;
  firstDay?: string;
};

type Card = {
  place?: string;
  latitude?: number;
  longitude?: number;
  daily?: { date: string }[];
};

export const shownWeather = ({ place, latitude, longitude, daily }: Card): ShownWeather => ({
  place,
  latitude,
  longitude,
  firstDay: daily?.[0]?.date,
});

/** The weather cards these replies show. */
export function shownWeatherCards(replies: Pick<Doc<"messages">, "phases">[]) {
  return replies.flatMap((reply) =>
    (reply.phases ?? []).flatMap((phase) =>
      phase.kind === "weather" && !phase.pending && !phase.error ? [shownWeather(phase)] : [],
    ),
  );
}

/** Whether one of these cards has the same place and the same days. A card from
 *  yesterday doesn't: its week has moved on. */
export function isWeatherShown(cards: ShownWeather[], card: ShownWeather) {
  return cards.some(
    (shown) =>
      shown.firstDay === card.firstDay &&
      shown.place === card.place &&
      (card.place !== undefined ||
        (shown.latitude === card.latitude && shown.longitude === card.longitude)),
  );
}
