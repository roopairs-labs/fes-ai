import type { PlanMenu } from "@whirl/backend/convex/aiPlans/menu";
import { parsePlanModel, planModelName } from "@whirl/backend/convex/aiPlans/modelNames";
import { planName, type PlanModel } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import type { DirectProvider } from "@whirl/backend/convex/inference/directModel";
import type { KeyState } from "@whirl/backend/convex/modelKeys/menu";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";
import { IconUserFilled } from "@tabler/icons-react";

import { NO_REASONING, REASONING_LEVELS, type ComposerModel, type OwnSource } from "./models";

/* What a person's own AI plan and API keys add to the composer's lineup, and
   which model then really answers. lib/use-composer-lineup.ts gathers it. */

export type OwnModels = {
  /** Connected plans and what each can use. */
  plans: PlanMenu[];
  /** Catalog slugs that run on the person's own key. */
  keyed: string[];
  /** What their keys and workspace change about the rest of the catalog. */
  state: KeyState;
};

/** Someone with nothing of their own to say anything about. */
export const NO_KEY_STATE: KeyState = {
  controls: false,
  workspaceOff: false,
  onOpenRouterKey: false,
  sharedKey: false,
  held: [],
};

/** "your ChatGPT plan", "your OpenAI key". */
export const ownSourceLabel = ({ kind, provider }: OwnSource) =>
  kind === "plan" ? `your ${planName(provider)} plan` : `your ${KEY_PROVIDERS[provider].name} key`;

function planEntry(provider: AiPlanProvider, { id, name, vision, reasoning }: PlanModel): ComposerModel {
  return {
    key: planModelName({ provider, modelId: id }),
    name,
    fullName: name,
    icon: IconUserFilled,
    aliases: [id.toLowerCase(), provider, "plan"],
    vision,
    files: false,
    imageOutput: false,
    thinkingLevels: reasoning ? REASONING_LEVELS : NO_REASONING,
    whiteLabel: false,
    autoGates: false,
    own: { kind: "plan", provider },
  };
}

/** The models on connected plans. A picked one stays while nobody has heard yet
 *  whether the plan has it, so the composer never wears another model's face
 *  while the send goes to the plan. */
function planEntries(plans: PlanMenu[], pick: string, loaded: boolean): ComposerModel[] {
  const entries = plans.flatMap(({ provider, models }) => models.map((model) => planEntry(provider, model)));
  const wanted = parsePlanModel(pick);
  if (!wanted || entries.some((entry) => entry.key === pick)) return entries;
  const plan = plans.find(({ provider }) => provider === wanted.provider);
  if (loaded && plan?.models.length !== 0) return entries;
  const unknown = { id: wanted.modelId, name: wanted.modelId, vision: true, reasoning: false };
  return [...entries, planEntry(wanted.provider, unknown)];
}

/** The catalog with the models on the person's own key marked, without those
 *  whose key is turned off, then the models on their plans. */
export function composerLineup(
  catalog: ComposerModel[],
  { plans, keyed, state }: OwnModels,
  { pick, loaded }: { pick: string; loaded: boolean },
): ComposerModel[] {
  const onKey = new Set(keyed);
  const off = new Set(state.held.map(({ slug }) => slug));
  const offered = off.size > 0 ? catalog.filter((model) => !off.has(model.key)) : catalog;
  const marked = offered.map((model) =>
    onKey.has(model.key)
      ? { ...model, own: { kind: "key" as const, provider: model.key.split("/")[0] as DirectProvider } }
      : model,
  );
  return [...marked, ...planEntries(plans, pick, loaded)];
}

/** The model that really answers a pick: the free tier's own, unless the
 *  person's plan or key pays for what they picked. */
export const answeringModel = (picked: ComposerModel, freeModel: ComposerModel | undefined): ComposerModel =>
  picked.own ? picked : (freeModel ?? picked);

/** What to tell someone whose pick can't be used any more, or null while it can.
 *  Only ask once the server has answered. */
export function lostPickNotice({
  pick,
  own,
  wasOnKey,
  blocked,
  pickName,
  fallbackName,
}: {
  pick: string;
  own: OwnModels;
  /** It ran on their own key before. */
  wasOnKey: boolean;
  /** Without that key, their plan with us can't reach it. */
  blocked: boolean;
  pickName: string;
  fallbackName: string;
}): string | null {
  const held = own.state.held.find(({ slug }) => slug === pick);
  if (held) {
    const why =
      held.reason === "paused"
        ? `Your ${KEY_PROVIDERS[held.provider].name} key is paused`
        : "Your workspace turned off using your own keys";
    return `${why}, so you're on ${fallbackName}.`;
  }
  const planPick = parsePlanModel(pick);
  if (planPick) {
    const name = planName(planPick.provider);
    const plan = own.plans.find(({ provider }) => provider === planPick.provider);
    if (!plan) return `No ${name} plan is ready to use, so you're on ${fallbackName}.`;
    const gone = plan.models.length > 0 && !plan.models.some(({ id }) => id === planPick.modelId);
    return gone ? `Your ${name} plan doesn't include ${planPick.modelId} now, so you're on ${fallbackName}.` : null;
  }
  if (!wasOnKey || !blocked || own.keyed.includes(pick)) return null;
  const provider = KEY_PROVIDERS[pick.split("/")[0] as DirectProvider]?.name;
  return provider ? `Your ${provider} key can't be used for ${pickName} now, so you're on ${fallbackName}.` : null;
}
