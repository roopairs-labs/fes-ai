import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { hashInviteToken } from "../../convex/membership/invites";
import { allRows, applySettings, identityOf, mirrorEmail, NOW, openWorld, type World } from "./lib/world";

/* An invite link is meant to let someone outside Acme in, so it has no
   ordinary case. What must hold: nobody who sits in another workspace gets a
   seat or a role from one, whatever state the link is in. */

const TOKEN = "invite-link-to-acme-as-owner";
const DAY = 24 * 60 * 60 * 1000;

const linkStates = (userId: string): Record<string, Partial<Doc<"invites">>> => ({
  open: {},
  used: { acceptedAt: NOW, acceptedBy: userId },
  revoked: { revokedAt: NOW },
  expired: { expiresAt: NOW },
});

async function invite(world: World, email: string, state: Partial<Doc<"invites">> = {}) {
  const { workspaceId, owner } = world.acme.side;
  const tokenHash = await hashInviteToken(TOKEN);
  return await world.t.run((ctx) =>
    ctx.db.insert("invites", {
      workspaceId, email, role: "owner", tokenHash, invitedBy: owner.userId, expiresAt: NOW + DAY, createdAt: NOW, ...state,
    }),
  );
}

describe.each(["invite_only", "public"] as const)("Acme's invite links (%s)", (accessMode) => {
  applySettings(accessMode);

  test("seat nobody who sits in another workspace", async () => {
    const { intruders } = await openWorld({ areas: [] });
    for (const { who, caller } of intruders) {
      for (const [state, fields] of Object.entries(linkStates(caller.userId))) {
        const world = await openWorld({ areas: [] });
        const inviteId = await invite(world, caller.email, fields);
        const before = await allRows(world.t);
        const client = world.t.withIdentity(identityOf(caller));
        for (const by of [{ token: TOKEN }, { inviteId }]) {
          await client.mutation(api.membership.invites.accept, by).catch(() => null);
          expect(await allRows(world.t), `${who}, ${state} link`).toEqual(before);
        }
      }
    }
  });

  test("seat the invited person who sits nowhere", async () => {
    const world = await openWorld({ areas: [] });
    const newcomer = { userId: "user_newcomer", email: "newcomer@acme.test", name: "Newcomer" };
    await world.t.run((ctx) => mirrorEmail(ctx, newcomer));
    await invite(world, newcomer.email);
    const accepted = await world.t.withIdentity(identityOf(newcomer)).mutation(api.membership.invites.accept, { token: TOKEN });
    expect(accepted).toEqual({ workspaceId: world.acme.side.workspaceId, role: "owner" });
  });
});
