/** A fresh id for one send or enqueue. The server returns the first call's
 *  ids for a repeat with the same id (convex/turns.ts findSentTurn), so a
 *  retry after a dropped connection never sends twice. */
export function newClientSendId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
