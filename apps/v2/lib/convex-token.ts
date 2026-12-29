/** Which token to ask Clerk for when calling Convex, by the `aud` in the
 *  session's claims: the session's own once Clerk's Convex integration is on,
 *  else the one from its "convex" template. Convex's own library for Clerk makes
 *  the same choice. Only the session's own says which session it is, and a host
 *  app's sessions need that. */
export const convexTokenOptions = (audience: unknown): { template?: "convex" } =>
  audience === "convex" ? {} : { template: "convex" };
