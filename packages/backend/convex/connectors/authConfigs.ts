import { v } from "convex/values";

import { internal } from "../_generated/api";
import {
  type ActionCtx,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { appAccess, scopeList } from "./appAccess";
import { ComposioApiError, type ComposioClient } from "./composioApi";
import type { ConnectAttempt } from "./validators";

// An auth config is Composio's record of how people sign in to an app and what
// they are asked for. For the apps in appAccess.ts we make our own small one,
// the first time someone connects after its permissions change, and use it from
// then on. Older ones stay at Composio: deleting one takes its connections with
// it.
//
// Only a connection that works shows that Composio and Google or Microsoft
// accept the small one, so it never gets to stop anybody:
//
// - Composio refuses it, or doesn't answer when we make it: the same click signs in the way it did before, with
//   the store listing's auth config or Composio's own default.
// - The provider's page refuses it, which we never hear about, or Composio
//   refuses the finished connection its session: until the small one has worked
//   for one person, somebody whose last try was with it gets the old way next.
// - COMPOSIO_DEFAULT_PERMISSIONS takes an app back to the old way and all its
//   tools, with no release.

/** Whether this deployment keeps an app on the old, wider sign-in: "all", or
 *  Composio's names for the apps, as in "gmail,outlook". */
export function keepsDefaults(toolkit: string): boolean {
  const apps = (process.env.COMPOSIO_DEFAULT_PERMISSIONS ?? "").toLowerCase().split(/[\s,]+/);
  return apps.includes("all") || apps.includes(toolkit);
}

/** The permissions to ask for in this app, as Composio takes them. Null for an
 *  app that keeps Composio's own. */
function wantedScopes(toolkit: string): string | null {
  const access = appAccess(toolkit);
  return access && !keepsDefaults(toolkit) ? scopeList(access) : null;
}

const savedConfig = (ctx: QueryCtx | MutationCtx, toolkit: string) =>
  ctx.db
    .query("composioAuthConfigs")
    .withIndex("by_toolkit", (q) => q.eq("toolkit", toolkit))
    .unique();

/** Whether an app that should ask for little is asking for more, because it was
 *  taken back, the small auth config was refused, or this person's sign-in,
 *  still under way, went the old way after a try with the small one. */
export async function asksForMore(
  ctx: QueryCtx,
  toolkit: string,
  attempt?: ConnectAttempt,
): Promise<boolean> {
  if (!appAccess(toolkit)) return false;
  const scopes = wantedScopes(toolkit);
  if (!scopes) return true;
  const row = await savedConfig(ctx, toolkit);
  if (row?.scopes !== scopes) return false;
  if (row.refusedAt !== undefined) return true;
  const wentTheOldWay = attempt && !attempt.usedAt && !attempt.authConfigId;
  return Boolean(wentTheOldWay) && row.provenAt === undefined;
}

type SavedConfig = { authConfigId?: string; proven: boolean; refused: boolean };

export const current = internalQuery({
  args: { toolkit: v.string(), scopes: v.string() },
  handler: async (ctx, { toolkit, scopes }): Promise<SavedConfig | null> => {
    const row = await savedConfig(ctx, toolkit);
    if (row?.scopes !== scopes) return null;
    return {
      authConfigId: row.authConfigId,
      proven: row.provenAt !== undefined,
      refused: row.refusedAt !== undefined,
    };
  },
});

/** Save a new auth config and answer with the one to use. When two people
 *  connect at once the first one saved wins, and the other is deleted, since
 *  nobody has signed in with it. */
export const save = internalMutation({
  args: { toolkit: v.string(), scopes: v.string(), authConfigId: v.string() },
  handler: async (ctx, args): Promise<string> => {
    const row = await savedConfig(ctx, args.toolkit);
    if (row?.scopes === args.scopes && row.authConfigId) {
      await ctx.scheduler.runAfter(0, internal.composio.deleteFromComposio, {
        authConfigId: args.authConfigId,
      });
      return row.authConfigId;
    }
    const next = { ...args, createdAt: Date.now() };
    if (row) await ctx.db.replace(row._id, next);
    else await ctx.db.insert("composioAuthConfigs", next);
    return args.authConfigId;
  },
});

/** Note whether Composio took the small set just now, for asksForMore. */
export const setRefused = internalMutation({
  args: { toolkit: v.string(), scopes: v.string(), refused: v.boolean() },
  handler: async (ctx, { toolkit, scopes, refused }): Promise<null> => {
    const row = await savedConfig(ctx, toolkit);
    const refusedAt = refused ? Date.now() : undefined;
    if (row?.scopes === scopes) await ctx.db.patch(row._id, { refusedAt });
    else {
      const next = { toolkit, scopes, refusedAt, createdAt: Date.now() };
      if (row) await ctx.db.replace(row._id, next);
      else await ctx.db.insert("composioAuthConfigs", next);
    }
    return null;
  },
});

/** An account that signed in with this auth config has its session, so it works. */
export async function markProven(
  ctx: MutationCtx,
  toolkit: string,
  authConfigId: string,
): Promise<void> {
  const row = await savedConfig(ctx, toolkit);
  if (row?.authConfigId !== authConfigId || row.provenAt !== undefined) return;
  await ctx.db.patch(row._id, { provenAt: Date.now() });
}

/** Get a sign-in with the small auth config, or the old way when there is none
 *  to use or Composio refuses it. `signIn` is given the small one's id, or
 *  undefined for the old way. */
export async function withSmallestAccess<T>(
  ctx: ActionCtx,
  client: ComposioClient,
  { toolkit, linkAuthConfigId }: { toolkit: string; linkAuthConfigId?: string },
  signIn: (authConfigId: string | undefined) => Promise<T>,
): Promise<T> {
  const scopes = wantedScopes(toolkit);
  if (!scopes) return signIn(undefined);

  const saved: SavedConfig | null = await ctx.runQuery(internal.connectors.authConfigs.current, {
    toolkit,
    scopes,
  });
  const lastTry = saved?.authConfigId && saved.authConfigId === linkAuthConfigId;
  if (lastTry && !saved.proven) {
    console.warn(
      `[connectors] ${toolkit}: the last try with the smaller permissions didn't work, and none has yet. Using the old way this time.`,
    );
    return signIn(undefined);
  }

  const theOldWay = async (error: unknown) => {
    const why = error instanceof ComposioApiError ? `${error.status} ${error.message}` : String(error);
    console.error(
      `[connectors] ${toolkit}: Composio didn't take the smaller permissions (${why}). Using the old way. A 401 or 403 means COMPOSIO_API_KEY can't write auth configs (docs/fes/LAUNCH.md, section 5).`,
    );
    await ctx.runMutation(internal.connectors.authConfigs.setRefused, {
      toolkit,
      scopes,
      refused: true,
    });
    return signIn(undefined);
  };

  let authConfigId = saved?.authConfigId;
  if (!authConfigId) {
    let made: string;
    try {
      made = await client.createAuthConfig(toolkit, scopes);
    } catch (error) {
      // Connecting the old way never needs this request, so no answer to it
      // mustn't stop anybody either.
      return theOldWay(error);
    }
    authConfigId = (await ctx.runMutation(internal.connectors.authConfigs.save, {
      toolkit,
      scopes,
      authConfigId: made,
    })) as string;
  }

  let result: T;
  try {
    result = await signIn(authConfigId);
  } catch (error) {
    // Anything else is ours to say, like a seat that ended meanwhile, or no
    // answer at all, which the old way wouldn't get either.
    if (!(error instanceof ComposioApiError)) throw error;
    return theOldWay(error);
  }
  if (saved?.refused) {
    await ctx.runMutation(internal.connectors.authConfigs.setRefused, {
      toolkit,
      scopes,
      refused: false,
    });
  }
  return result;
}
