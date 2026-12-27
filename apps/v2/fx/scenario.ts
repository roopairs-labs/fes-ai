/* Which world the doubles answer from. Set per page load by the audit runner:
   localStorage.setItem("fx", JSON.stringify({ auth: "out" })). */

export type FxScenario = {
  /** Clerk's answer. */
  auth: "in" | "out";
  /** What membership/access:me says about this person. */
  access: "public" | "member" | "admin" | "nonmember" | "pending";
  /** Populated screens, or the empty states. */
  data: "full" | "empty";
  /** Free-form switches individual fixtures read. */
  flags: Record<string, string>;
};

const DEFAULT: FxScenario = { auth: "in", access: "admin", data: "full", flags: {} };

let cached: FxScenario | null = null;

export function readScenario(): FxScenario {
  if (typeof window === "undefined") return DEFAULT;
  if (cached) return cached;
  let next = DEFAULT;
  try {
    const raw = window.localStorage.getItem("fx");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FxScenario>;
      next = { ...DEFAULT, ...parsed, flags: { ...DEFAULT.flags, ...(parsed.flags ?? {}) } };
    }
  } catch {
    // Unreadable storage: the default world.
  }
  cached = next;
  return next;
}
