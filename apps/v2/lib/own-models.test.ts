// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { CHAT_MODELS, wireModel, type ComposerModel } from "./models";
import { answeringModel, composerLineup, lostPickNotice, NO_KEY_STATE, type OwnModels } from "./own-models";

const PLAN_MODEL = "chatgpt:gpt-5.5";
const SLUG = "openai/gpt-5.4";
const PLAN = { id: "gpt-5.5", name: "GPT-5.5", vision: true, reasoning: true };

const catalog: ComposerModel = { ...CHAT_MODELS[0]!, key: SLUG, name: "GPT-5.4" };
const none: OwnModels = { plans: [], keyed: [], state: NO_KEY_STATE };
const planned: OwnModels = { ...none, plans: [{ provider: "chatgpt", models: [PLAN] }] };
const held = (reason: "paused" | "workspace_off"): OwnModels => ({
  ...none,
  state: { ...NO_KEY_STATE, controls: true, held: [{ slug: SLUG, provider: "openai", reason }] },
});

describe("the name a model is sent by", () => {
  test("a plan's model and a catalog slug ride as they are", () => {
    expect(wireModel(PLAN_MODEL)).toBe(PLAN_MODEL);
    expect(wireModel(SLUG)).toBe(SLUG);
  });

  test("a name nobody knows becomes Auto", () => {
    expect(wireModel("gemini:pro")).toBe("Auto");
    expect(wireModel("Fast")).toBe("Fast");
  });
});

describe("the composer's lineup", () => {
  const lineup = (own: OwnModels, pick = "Auto", loaded = true) =>
    composerLineup([catalog], own, { pick, loaded });

  test("marks the models on the person's key and adds their plan's", () => {
    const [keyed, plan] = lineup({ ...planned, keyed: [SLUG] });
    expect(keyed!.own).toEqual({ kind: "key", provider: "openai" });
    expect(plan).toMatchObject({ key: PLAN_MODEL, name: "GPT-5.5", own: { kind: "plan", provider: "chatgpt" } });
  });

  test("shows nothing of theirs when they have no plan or key", () => {
    expect(lineup(none)).toEqual([catalog]);
  });

  test("leaves out a model whose key is turned off", () => {
    expect(lineup(held("paused"), SLUG)).toEqual([]);
  });

  test("keeps a picked plan model's name while the server hasn't answered", () => {
    expect(lineup(none, PLAN_MODEL, false).map((model) => model.key)).toEqual([SLUG, PLAN_MODEL]);
    expect(lineup(none, PLAN_MODEL, true).map((model) => model.key)).toEqual([SLUG]);
  });

  test("on the free tier, only their own plan or key answers as picked", () => {
    const free = CHAT_MODELS.find((model) => model.key === "Fast")!;
    expect(answeringModel(catalog, free)).toBe(free);
    const theirs = lineup(planned)[1]!;
    expect(answeringModel(theirs, free)).toBe(theirs);
  });
});

describe("a pick that can't be used any more", () => {
  const ask = (pick: string, own: OwnModels, extra: { wasOnKey?: boolean; blocked?: boolean } = {}) =>
    lostPickNotice({
      pick, own, wasOnKey: false, blocked: false, pickName: "GPT-5.4", fallbackName: "Auto", ...extra,
    });

  test("says so for a plan that is gone or no longer has the model", () => {
    expect(ask(PLAN_MODEL, planned)).toBeNull();
    expect(ask(PLAN_MODEL, none)).toBe("No ChatGPT plan is ready to use, so you're on Auto.");
    expect(ask("chatgpt:gpt-9", planned)).toBe("Your ChatGPT plan doesn't include gpt-9 now, so you're on Auto.");
  });

  test("says so for a key that is turned off, whatever else could reach the model", () => {
    expect(ask(SLUG, held("paused"))).toBe("Your OpenAI key is paused, so you're on Auto.");
    expect(ask(SLUG, held("workspace_off"))).toBe(
      "Your workspace turned off using your own keys, so you're on Auto.",
    );
  });

  test("says so for a removed key only when the model is out of reach without it", () => {
    expect(ask(SLUG, none, { wasOnKey: true, blocked: true })).toBe(
      "Your OpenAI key can't be used for GPT-5.4 now, so you're on Auto.",
    );
    expect(ask(SLUG, none, { wasOnKey: true })).toBeNull();
    expect(ask(SLUG, { ...none, keyed: [SLUG] }, { wasOnKey: true, blocked: true })).toBeNull();
    expect(ask(SLUG, none, { blocked: true })).toBeNull();
  });
});
