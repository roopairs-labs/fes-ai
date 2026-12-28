/** What the server says about a card's job: whether it is recorded, and the key
 *  it has or would take. Null when the chat or account changed, undefined while
 *  asking. */
export type CardAnswer = { receipt: boolean; key: string; next?: string } | Error | null | undefined;

/** A company's profile used to record under a key of its own, not its card's,
 *  and a tab opened before that changed still does. A request under either one
 *  means the job is recorded. Another job takes the card's key. */
export function withProfileAttempt(card: CardAnswer, profile: CardAnswer): CardAnswer {
  if (!card || card instanceof Error) return card;
  if (!profile || profile instanceof Error) return profile;
  if (card.receipt || !profile.receipt) return card;
  return { receipt: true, key: profile.key, next: card.key };
}
