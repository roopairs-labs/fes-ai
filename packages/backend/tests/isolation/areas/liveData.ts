import { api, internal } from "../../../convex/_generated/api";
import { mcpServerRevision } from "../../../convex/agentKit/binding";
import { argsCacheKey, artifactScope, chartScope } from "../../../convex/inference/bindingRead";
import { defineArea } from "../lib/cases";
import { addPage } from "../lib/chat";
import { NOW } from "../lib/world";

const OF_THE_CALLER = { ownOnly: ["userId"] };
const CHECKED = "Internal. runBinding and runChartBinding pass what they have just looked up for their own caller.";
const showsAcmesOrders = { acmeGets: (answer: unknown) => JSON.stringify(answer).includes("May at acme") };
const namesAcmesApp = { acmeGets: (answer: unknown) => JSON.stringify(answer).includes("acme books") };

/** Visuals and charts that read a connected app each time they are opened. */
export const liveData = defineArea({
  files: ["artifactData"],

  async seed(ctx, side) {
    const { tag, workspaceId, me, thread } = side;
    const { audience } = (await ctx.db.get(thread))!;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };
    const chat = await ctx.db.insert("threads", { ...own, title: `Open orders, ${me.name}`, workspaceId, audience });
    const books = await ctx.db.insert("mcpServers", {
      ...own, name: `${tag} books`, url: `https://backend.composio.dev/tool_router/${tag}/mcp`, enabled: true, headers: [],
      composio: { toolkit: "books", status: "connected", sessionId: tag },
    });
    const source = { integration: `${tag} books`, tool: "list_orders" };
    const page = await addPage(ctx, side, chat, { runtime: "react", bindings: [{ id: "orders", ...source }] });
    const binding = { ...source, categoryField: "month", valueFields: ["orders"] };
    const reply = await ctx.db.insert("messages", {
      ...own, threadId: chat, role: "assistant", content: "Here are the orders.", status: "complete",
      phases: [{ kind: "chart", chart: { type: "bar", title: "Orders", series: [], binding } }],
    });

    // Both were opened a moment ago, so what the app said is still kept.
    const argsKey = `${argsCacheKey({})}@${books}:${await mcpServerRevision((await ctx.db.get(books))!)}`;
    const value = JSON.stringify([{ month: `May at ${tag}`, orders: 3 }]);
    for (const [scope, bindingId] of [[artifactScope(page), "orders"], [chartScope(reply, 0), "chart"]] as const) {
      await ctx.db.insert("artifactBindingCache", { scope, bindingId, argsKey, value, ok: true, fetchedAt: NOW });
      await ctx.db.insert("artifactBindingUsage", { scope, windowStart: NOW, count: 1 });
    }
    return { page, reply };
  },

  cases: (on) => [
    on.action(api.artifactData.runBinding, (side) => ({ htmlId: side.page, bindingId: "orders" }), showsAcmesOrders),
    on.action(
      api.artifactData.runBinding,
      (side) => ({ htmlId: side.page, bindingId: "orders", extraArgs: '{"page":2}', force: true }),
      { when: "the next page, straight from the app" },
    ),
    on.action(api.artifactData.runChartBinding, (side) => ({ messageId: side.reply, phaseIndex: 0 }), showsAcmesOrders),
    on.action(
      api.artifactData.runChartBinding,
      (side) => ({ messageId: side.reply, phaseIndex: 0, force: true }),
      { when: "straight from the app" },
    ),
    on.query(internal.artifactData.artifactBindings, (side) => ({ userId: side.me.userId, htmlId: side.page }), {
      ...OF_THE_CALLER, ...namesAcmesApp,
    }),
    on.query(internal.artifactData.chartBinding, (side) => ({ userId: side.me.userId, messageId: side.reply, phaseIndex: 0 }), {
      ...OF_THE_CALLER, ...namesAcmesApp,
    }),
    on.query(internal.artifactData.userServers, (side) => ({ userId: side.me.userId }), OF_THE_CALLER),
  ],

  exempt: {
    "artifactData:readCachedBinding": CHECKED,
    "artifactData:writeCachedBinding": CHECKED,
    "artifactData:claimBindingCall": CHECKED,
  },
});
