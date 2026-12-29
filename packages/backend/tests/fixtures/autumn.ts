import type { Id } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";

export async function addBillingSeat(
  ctx: MutationCtx,
  userId: string,
  workspaceId: Id<"workspaces">,
  role: "owner" | "admin" | "member" = "member",
) {
  const now = Date.now();
  return await ctx.db.insert("memberships", {
    workspaceId, userId, role, status: "active",
    email: `${userId}@billing.example.test`, createdAt: now, updatedAt: now,
  });
}

export async function seedBillingWorkspace(ctx: MutationCtx, userId: string) {
  const workspaceId = await ctx.db.insert("workspaces", {
    name: "Fixture company", ownerUserId: userId, kind: "company", createdAt: Date.now(),
  });
  await addBillingSeat(ctx, userId, workspaceId, "owner");
  return workspaceId;
}

type Customer = { features: Record<string, { balance: number } | undefined> };

export async function autumnFixture<T extends Customer>(request: Request, customer: T) {
  const { pathname } = new URL(request.url);
  if (pathname === "/v1/check") {
    const body = await request.json() as {
      feature_id?: string;
      required_balance?: number;
      lock?: { enabled?: boolean };
    };
    if (body.lock?.enabled && body.feature_id) {
      const pool = body.feature_id === "ai_cost" ? "usage" : body.feature_id;
      return Response.json({
        allowed: (customer.features[pool]?.balance ?? 0) >= (body.required_balance ?? 1),
      });
    }
  }
  if (pathname === "/v1/balances.finalize") return Response.json({ success: true });
  if (pathname === "/v1/track") return Response.json({ id: "event", code: "event_received" });
  return Response.json(customer);
}
