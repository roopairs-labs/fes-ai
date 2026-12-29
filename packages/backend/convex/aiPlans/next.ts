import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { directModelFor, type DirectProvider } from "../inference/directNames";
import { keyAnswers, modelOnSavedKey } from "../modelKeys/answers";
import { findKey } from "../modelKeys/manage";
import type { ModelKeyProvider } from "../modelKeys/tables";
import { MAX_MODELS } from "../models";
import { canAnswerChats } from "./chat";
import { holdOn } from "./controls";
import { parsePlanModel, planModelName } from "./modelNames";
import { connectionsOf, type Connection } from "./order";
import { findConnection } from "./rows";
import { canConnect } from "./switches";
import type { AiPlanProvider, ConnectionRef } from "./tables";

/* Where a reply goes when its plan or key has nothing left: down the person's
   order, starting after the one that ran out, to the first that can answer. */

const PLAN_MAKERS: Record<AiPlanProvider, string> = {
  chatgpt: "openai",
  grok: "x-ai",
  claude: "anthropic",
};

/** Whose model was asked for, under which name, and how the catalog lists it. */
type Wanted = { maker: string; id: string; slug: string };

function wantedModel(model: string | undefined): Wanted | null {
  const pick = parsePlanModel(model);
  if (pick) {
    const maker = PLAN_MAKERS[pick.provider];
    return { maker, id: pick.modelId, slug: `${maker}/${pick.modelId}` };
  }
  const direct = model ? directModelFor(model) : null;
  return direct && { maker: direct.provider, id: direct.modelId, slug: model! };
}

/** The catalog models that answer a chat, first as the model menu lists them
 *  (apps/v2/lib/model-catalog.ts). */
async function listedModels(ctx: QueryCtx): Promise<Doc<"models">[]> {
  const rows = await ctx.db
    .query("models")
    .withIndex("by_enabled", (q) => q.eq("enabled", true))
    .take(MAX_MODELS);
  return rows
    .filter((row) => row.tier === undefined && keyAnswers(row))
    .sort(
      (a, b) => Number(a.legacy === true) - Number(b.legacy === true) || b.createdAt - a.createdAt,
    );
}

/** The same model if the plan has it, else the first it lists. */
async function onPlan(
  ctx: QueryCtx,
  userId: string,
  provider: AiPlanProvider,
  wanted: Wanted | null,
): Promise<string | null> {
  if (!canAnswerChats(provider) || !canConnect({ userId, provider })) return null;
  const row = await findConnection(ctx, { userId, provider });
  if (row?.state.kind !== "connected" || (row.limitedUntil ?? 0) > Date.now()) return null;
  if (await holdOn(ctx, userId, row)) return null;
  const list = row.models?.list ?? [];
  const same = wanted?.maker === PLAN_MAKERS[provider] ? list.find(({ id }) => id === wanted.id) : undefined;
  const model = same ?? list[0];
  return model ? planModelName({ provider, modelId: model.id }) : null;
}

/** As onPlan, for a saved key. OpenRouter serves Auto whatever else it has, and
 *  as for a message sent on it (modelKeys/sentOn.ts), only a key known to work
 *  will do. */
async function onKey(
  ctx: QueryCtx,
  userId: string,
  provider: ModelKeyProvider,
  wanted: Wanted | null,
): Promise<string | null> {
  const key = await findKey(ctx, userId, provider);
  if (!key || (await holdOn(ctx, userId, key))) return null;
  if (key.status === "invalid" || (provider === "openrouter" && key.status !== "valid")) return null;
  const listed = await listedModels(ctx);
  if (provider === "openrouter") {
    return listed.find(({ slug }) => slug === wanted?.slug)?.slug ?? "Auto";
  }
  return directSlug(listed, provider, wanted);
}

function directSlug(listed: Doc<"models">[], provider: DirectProvider, wanted: Wanted | null) {
  const own = listed.flatMap(({ slug }) => {
    const model = modelOnSavedKey(slug);
    return slug && model?.provider === provider ? [{ slug, id: model.modelId }] : [];
  });
  const same = wanted?.maker === provider ? own.find(({ id }) => id === wanted.id) : undefined;
  return (same ?? own[0])?.slug ?? null;
}

export type Destination = {
  to: ConnectionRef;
  model: string;
  ownKey?: ModelKeyProvider;
};

async function destinationOn(
  ctx: QueryCtx,
  userId: string,
  { provider, kind }: Connection,
  wanted: Wanted | null,
): Promise<Destination | null> {
  const to = { kind, provider };
  if (kind === "plan") {
    const model = await onPlan(ctx, userId, provider as AiPlanProvider, wanted);
    return model ? { to, model } : null;
  }
  const ownKey = provider as ModelKeyProvider;
  const model = await onKey(ctx, userId, ownKey, wanted);
  return model ? { to, model, ownKey } : null;
}

/** `ranOut` is every plan and key this reply has tried, the last one just now. */
export async function nextConnection(
  ctx: QueryCtx,
  userId: string,
  { model, ranOut }: { model: string | undefined; ranOut: ConnectionRef[] },
): Promise<Destination | null> {
  const all = await connectionsOf(ctx, userId);
  const from = all.findIndex(({ provider }) => provider === ranOut.at(-1)?.provider);
  const inTurn = [...all.slice(from + 1), ...all.slice(0, Math.max(from, 0))];
  const tried = new Set(ranOut.map(({ provider }) => provider));
  const wanted = wantedModel(model);
  for (const connection of inTurn) {
    if (tried.has(connection.provider)) continue;
    const destination = await destinationOn(ctx, userId, connection, wanted);
    if (destination) return destination;
  }
  return null;
}
