/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import { decryptSecret, encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* OAuth grant writes are compare-and-set. A silent refresh saves its new
   tokens only while the row still holds the grant it refreshed (the stored
   refresh token cipher) and the owner still has an active seat; otherwise
   nothing is written and the caller is told "stale". A provider rejecting a
   grant marks the row expired only while the row still holds that grant. A
   sign-in callback stores its grant only for a seated owner and an open
   flow. */

const modules = import.meta.glob("/convex/**/*.ts");
const TOKEN_URL = "https://auth.example.com/token";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seed(t: T, refreshTokenCipher: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const membershipId = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: "https://mcp.example.com/mcp",
      enabled: true,
      authMode: "oauth",
      headers: [],
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: TOKEN_URL,
        refreshTokenCipher,
        connected: true,
      },
      authExpiredAt: 1,
      createdAt: now,
      updatedAt: now,
    });
    return { serverId, membershipId };
  });
}

/** The grant generation a refresh resolved (authRevision included). */
const revisionOf = (t: T, serverId: Id<"mcpServers">) =>
  t.run(async (ctx) => await mcpServerRevision((await ctx.db.get(serverId))!));

const removeSeat = (t: T, membershipId: Id<"memberships">) =>
  t.run((ctx) => ctx.db.patch(membershipId, { status: "removed" }));

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("updateOAuthTokens (silent refresh)", () => {
  test("saves when the row still holds the refreshed grant and the owner is seated", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "access-2-cipher",
      refreshTokenCipher: "refresh-2-cipher",
      expiresAt: 123,
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect(result).toBe("updated");
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.oauth?.accessTokenCipher).toBe("access-2-cipher");
    expect(row?.oauth?.refreshTokenCipher).toBe("refresh-2-cipher");
    expect(row?.authExpiredAt).toBeUndefined();
  });

  test("a late refresh does not overwrite a reconnect that landed first", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    // The user reconnects while a turn's refresh is in flight.
    const reconnected = await encryptSecret("refresh-new-account");
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, {
        oauth: { ...row!.oauth!, refreshTokenCipher: reconnected, accessTokenCipher: "fresh" },
      });
    });
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      refreshTokenCipher: "late-refresh",
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });

  test("a refresh that lands after the owner's seat ended writes nothing", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId, membershipId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await removeSeat(t, membershipId);
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });

  test("a caller that names no grant is always stale", async () => {
    const t = setup();
    const { serverId } = await seed(t, await encryptSecret("refresh-1"));
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });

  test("a disconnect that landed first is not undone", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, {
        oauth: { ...row!.oauth!, refreshTokenCipher: undefined, connected: false },
      });
    });
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.oauth?.connected).toBe(false);
    expect(row?.oauth?.accessTokenCipher).toBeUndefined();
  });
});

describe("overlapping refreshes from the same grant", () => {
  /* Two turns refresh the same stored refresh token R at once. A answers
     without a new refresh token, so the old one is re-saved (under a new
     cipher). B rotates it to R2, which makes R dead at the provider. R2 must
     end up stored whichever save lands first. */
  async function overlap(order: "A then B" | "B then A") {
    const t = setup();
    const started = await encryptSecret("refresh-R");
    const { serverId } = await seed(t, started);
    const rev = await revisionOf(t, serverId);
    const saveA = () =>
      encryptSecret("refresh-R").then((refreshTokenCipher) =>
        t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
          serverId,
          accessTokenCipher: "access-A",
          refreshTokenCipher,
          expectedRefreshTokenCipher: started,
          expectedServerRevision: rev,
        }),
      );
    const saveB = () =>
      encryptSecret("refresh-R2").then((refreshTokenCipher) =>
        t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
          serverId,
          accessTokenCipher: "access-B",
          refreshTokenCipher,
          expectedRefreshTokenCipher: started,
          expectedServerRevision: rev,
        }),
      );
    const results =
      order === "A then B" ? [await saveA(), await saveB()] : [await saveB(), await saveA()];
    const row = await t.run((ctx) => ctx.db.get(serverId));
    return {
      results,
      refreshToken: await decryptSecret(row!.oauth!.refreshTokenCipher!),
      accessToken: row!.oauth!.accessTokenCipher,
    };
  }

  test("the access-only answer saves first: the rotated token still saves over it", async () => {
    const { results, refreshToken, accessToken } = await overlap("A then B");
    expect(results).toEqual(["updated", "updated"]);
    expect(refreshToken).toBe("refresh-R2");
    expect(accessToken).toBe("access-B");
  });

  test("the rotated token saves first: the access-only answer is stale", async () => {
    const { results, refreshToken, accessToken } = await overlap("B then A");
    expect(results).toEqual(["updated", "stale"]);
    expect(refreshToken).toBe("refresh-R2");
    expect(accessToken).toBe("access-B");
  });
});

describe("markAuthExpired after a rejected refresh", () => {
  test("a rejection of a grant the row no longer holds marks nothing", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    const rotated = await encryptSecret("refresh-2");
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, { oauth: { ...row!.oauth!, refreshTokenCipher: rotated } });
    });
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.authExpiredAt).toBeUndefined();
    expect(row?.lastError).toBeUndefined();
  });

  test("a rejection of the grant the row still holds marks it expired", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.authExpiredAt).toBe(5);
  });

  test("a matching token with no generation marks nothing (an older caller)", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: old,
    });
    expect((await t.run((ctx) => ctx.db.get(serverId)))?.authExpiredAt).toBeUndefined();
  });

  test("an owner whose seat ended is not marked", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId, membershipId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    await removeSeat(t, membershipId);
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect((await t.run((ctx) => ctx.db.get(serverId)))?.authExpiredAt).toBeUndefined();
  });
});

describe("a reconnect that returns the same refresh token value", () => {
  async function reconnectSameToken(t: T, serverId: Id<"mcpServers">) {
    // completeOAuth bumps authRevision; the provider reused the token value.
    const again = await encryptSecret("refresh-1");
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, {
        oauth: { ...row!.oauth!, refreshTokenCipher: again, accessTokenCipher: "new-grant" },
        authRevision: Date.now() + 1,
      });
    });
  }

  test("an old refresh does not overwrite the new grant", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    const rev = await revisionOf(t, serverId);
    await reconnectSameToken(t, serverId);
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });

  test("an old refresh's rejection does not mark the new grant expired", async () => {
    const t = setup();
    const old = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, old);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    const rev = await revisionOf(t, serverId);
    await reconnectSameToken(t, serverId);
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: old,
      expectedServerRevision: rev,
    });
    expect((await t.run((ctx) => ctx.db.get(serverId)))?.authExpiredAt).toBeUndefined();
  });
});

describe("ciphers that won't decrypt never match", () => {
  test("an identical malformed cipher on both sides is stale", async () => {
    const t = setup();
    const { serverId } = await seed(t, "not-a-cipher");
    const rev = await revisionOf(t, serverId);
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      expectedRefreshTokenCipher: "not-a-cipher",
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
  });

  test("an identical cipher under another key is stale and marks nothing", async () => {
    const t = setup();
    const foreign = await encryptSecret("refresh-1");
    const { serverId } = await seed(t, foreign);
    await t.run((ctx) => ctx.db.patch(serverId, { authExpiredAt: undefined }));
    const rev = await revisionOf(t, serverId);
    vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(9))));
    const result = await t.mutation(internal.mcpOAuthFlow.updateOAuthTokens, {
      serverId,
      accessTokenCipher: "late-access",
      expectedRefreshTokenCipher: foreign,
      expectedServerRevision: rev,
    });
    expect(result).toBe("stale");
    await t.mutation(internal.mcpServers.markAuthExpired, {
      id: serverId,
      reason: "Sign-in expired: invalid_grant",
      at: 5,
      expectedRefreshTokenCipher: foreign,
      expectedServerRevision: rev,
    });
    expect((await t.run((ctx) => ctx.db.get(serverId)))?.authExpiredAt).toBeUndefined();
  });
});

describe("completeOAuth (sign-in callback)", () => {
  async function openFlow(t: T, serverId: Id<"mcpServers">) {
    return await t.run((ctx) =>
      ctx.db.insert("mcpOAuthFlows", {
        userId: "bob",
        serverId,
        state: "state-1",
        codeVerifier: "verifier",
        redirectUri: "https://example.convex.site/mcp/oauth/callback",
        createdAt: Date.now(),
      }),
    );
  }

  test("a seated owner's open flow stores the grant", async () => {
    const t = setup();
    const { serverId } = await seed(t, await encryptSecret("refresh-1"));
    const flowId = await openFlow(t, serverId);
    const result = await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId,
      serverId,
      accessTokenCipher: "access-new",
    });
    expect(result).toBe("stored");
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.oauth?.accessTokenCipher).toBe("access-new");
    expect(await t.run((ctx) => ctx.db.get(flowId))).toBeNull();
  });

  test("a callback that finishes after the owner's seat ended stores nothing", async () => {
    const t = setup();
    const { serverId, membershipId } = await seed(t, await encryptSecret("refresh-1"));
    const flowId = await openFlow(t, serverId);
    await removeSeat(t, membershipId);
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId,
      serverId,
      accessTokenCipher: "access-new",
    });
    expect(result).toBe("access");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
    expect(await t.run((ctx) => ctx.db.get(flowId))).toBeNull();
  });

  test("a flow that belongs to another server stores nothing", async () => {
    const t = setup();
    const { serverId } = await seed(t, await encryptSecret("refresh-1"));
    const other = await seed(t, await encryptSecret("refresh-2"));
    const flowId = await openFlow(t, other.serverId);
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId,
      serverId,
      accessTokenCipher: "access-new",
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });

  test("a callback whose flow a newer Connect replaced stores nothing", async () => {
    const t = setup();
    const { serverId } = await seed(t, await encryptSecret("refresh-1"));
    const flowId = await openFlow(t, serverId);
    await t.run((ctx) => ctx.db.delete(flowId));
    const before = await t.run((ctx) => ctx.db.get(serverId));
    const result = await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId,
      serverId,
      accessTokenCipher: "access-new",
    });
    expect(result).toBe("stale");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toEqual(before);
  });
});
