import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "../_generated/server";
import { decryptSecret } from "../inference/crypto";
import { revokeSignIn } from "../inference/mcpRevoke";
import { CLEANUP_STALE_MS, SEAT_ENDED_RETRY_DELAYS_MS } from "./rows";

/* Sign-ins to apps we connect to directly, kept after their connection ended
   until the app has been asked to revoke them (`endedSignIns`). Nothing else
   reads that table, so a sign-in in it can't be used. */

const SWEEP_LIMIT = 100;

const schedule = (ctx: MutationCtx, id: Id<"endedSignIns">, delayMs: number) =>
  ctx.scheduler.runAfter(delayMs, internal.connectors.signInRevoke.run, { id });

type SignIn = Pick<
  NonNullable<Doc<"mcpServers">["oauth"]>,
  "clientId" | "clientSecretCipher" | "tokenEndpoint" | "accessTokenCipher" | "refreshTokenCipher"
>;

/** Queue the revoke of a server's sign-in, in the caller's transaction. A
 *  server with a saved key, or with no tokens, has nothing to revoke. */
export async function queueSignInRevoke(
  ctx: MutationCtx,
  server: { url: string; oauth?: SignIn },
): Promise<void> {
  const { oauth } = server;
  if (!oauth?.accessTokenCipher && !oauth?.refreshTokenCipher) return;
  const now = Date.now();
  const id = await ctx.db.insert("endedSignIns", {
    serverUrl: server.url,
    clientId: oauth.clientId,
    clientSecretCipher: oauth.clientSecretCipher,
    tokenEndpoint: oauth.tokenEndpoint,
    accessTokenCipher: oauth.accessTokenCipher,
    refreshTokenCipher: oauth.refreshTokenCipher,
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  });
  await schedule(ctx, id, 0);
}

export const get = internalQuery({
  args: { id: v.id("endedSignIns") },
  handler: async (ctx, { id }): Promise<Doc<"endedSignIns"> | null> => await ctx.db.get(id),
});

/** Ask the app to revoke one sign-in. Asking twice is harmless. */
export const run = internalAction({
  args: { id: v.id("endedSignIns") },
  handler: async (ctx, { id }): Promise<null> => {
    const signIn: Doc<"endedSignIns"> | null = await ctx.runQuery(internal.connectors.signInRevoke.get, { id });
    if (!signIn) return null;
    const reveal = async (cipher: string | undefined) => (cipher ? await decryptSecret(cipher) : undefined);
    let answer: Awaited<ReturnType<typeof revokeSignIn>>;
    try {
      answer = await revokeSignIn({
        serverUrl: signIn.serverUrl,
        tokenEndpoint: signIn.tokenEndpoint,
        clientId: signIn.clientId,
        clientSecret: await reveal(signIn.clientSecretCipher),
        accessToken: await reveal(signIn.accessTokenCipher),
        refreshToken: await reveal(signIn.refreshTokenCipher),
      });
    } catch (error) {
      console.warn("[connectors] an ended sign-in can't be read, so it's deleted without a revoke:", error);
      answer = "cannot-revoke";
    }
    await ctx.runMutation(internal.connectors.signInRevoke.settle, { id, attempts: signIn.attempts, answer });
    return null;
  },
});

/** Delete our copy once the app has answered, or after the last try. */
export const settle = internalMutation({
  args: {
    id: v.id("endedSignIns"),
    attempts: v.number(),
    answer: v.union(v.literal("revoked"), v.literal("cannot-revoke"), v.literal("no-answer")),
  },
  handler: async (ctx, { id, attempts, answer }): Promise<null> => {
    const signIn = await ctx.db.get(id);
    if (!signIn || signIn.attempts !== attempts) return null;
    const delay = answer === "no-answer" ? SEAT_ENDED_RETRY_DELAYS_MS[attempts] : undefined;
    if (delay === undefined) {
      if (answer !== "revoked") {
        console.warn("sign_in_deleted_without_revoke", { host: new URL(signIn.serverUrl).host, answer });
      }
      await ctx.db.delete(id);
      return null;
    }
    await ctx.db.patch(id, { attempts: attempts + 1, nextAttemptAt: Date.now() + delay });
    await schedule(ctx, id, delay);
    return null;
  },
});

/** Cron (crons.ts, every 10 minutes): start the runs that died again. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const now = Date.now();
    const overdue = await ctx.db
      .query("endedSignIns")
      .withIndex("by_nextAttemptAt", (q) => q.lt("nextAttemptAt", now - CLEANUP_STALE_MS))
      .take(SWEEP_LIMIT);
    for (const { _id } of overdue) {
      await ctx.db.patch(_id, { nextAttemptAt: now });
      await schedule(ctx, _id, 0);
    }
    return overdue.length;
  },
});
