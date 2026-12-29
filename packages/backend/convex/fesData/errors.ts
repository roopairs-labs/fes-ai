/* Why FES Data gave no answer. The message is fixed text a person can read:
   nothing the service sent, no address and no key. The code is for the log. */

export type FesDataErrorCode =
  | "off"
  | "timeout"
  | "unreachable"
  | "redirect"
  | "too_large"
  | "version"
  | "shape"
  | "unauthorized"
  | "server"
  | "rate_limited";

export const UNAVAILABLE_MESSAGE = "FES Data isn't available right now.";

export class FesDataError extends Error {
  constructor(
    readonly code: FesDataErrorCode,
    message: string = UNAVAILABLE_MESSAGE,
  ) {
    super(message);
    this.name = "FesDataError";
  }
}

export function rateLimited(retryAfterSeconds: number): FesDataError {
  const wait =
    retryAfterSeconds < 120
      ? `${retryAfterSeconds} seconds`
      : `${Math.ceil(retryAfterSeconds / 60)} minutes`;
  return new FesDataError("rate_limited", `FES Data is busy. Try again in ${wait}.`);
}
