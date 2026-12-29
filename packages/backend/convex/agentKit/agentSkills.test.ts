/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { BUILTIN_SKILLS, findBuiltinSkill } from "../builtinSkills";
import schema from "../schema";

/* What an agent chat can load, through the production turn: the message is
   sent like the composer sends it, runAssistantTurn builds the prompt and the
   tools, and a fake model asks for skills by name. The built-in playbooks
   open for every agent; the user's own skills only when the recipe names
   them. Nothing leaves the test: fetch is replaced. */

const modules = import.meta.glob("/convex/**/*.ts");

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const PLAYBOOK = "Walk-in cooler or freezer warm";
const INSTALLED = { name: "Menu Costing", instructions: "Cost each plate to the cent." };
const CUSTOM = { name: "Payroll Notes", instructions: "Overtime starts after 8 hours." };

const recipe = {
  name: "Night Crew",
  instructions: "Help the night crew.",
  tools: { builtin: [], integrations: [] },
  skills: [] as string[],
  permissions: { mode: "read_only" as const },
  trigger: { kind: "chat" as const },
};

type ModelRequest = {
  tools?: { function: { name: string } }[];
  messages: { role: string; content: unknown }[];
};

/** Every request the turn sent to the model, in order. */
let requests: ModelRequest[] = [];

/** A model that asks for each skill in turn, then answers. */
function fakeModel(skills: string[]) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://openrouter.ai/api/v1/chat/completions")) {
      throw new Error(`Unexpected request to ${url}`);
    }
    requests.push(JSON.parse(String(init?.body)) as ModelRequest);
    const step = requests.length;
    const skill = skills[step - 1];
    const delta = skill
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${step}`,
              type: "function",
              function: { name: "load_skill", arguments: JSON.stringify({ skill }) },
            },
          ],
        }
      : { role: "assistant", content: "Check the door gasket first." };
    const chunk = (choice: object) =>
      `data: ${JSON.stringify({
        id: `gen-${step}`,
        model: "test/model",
        choices: [{ index: 0, ...choice }],
      })}\n\n`;
    return new Response(
      [
        chunk({ delta, finish_reason: null }),
        chunk({ delta: {}, finish_reason: skill ? "tool_calls" : "stop" }),
        "data: [DONE]\n\n",
      ].join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
}

beforeEach(() => {
  // The test runs the turn itself; fake timers keep the copy the send
  // schedules from running too.
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "test-only-placeholder");
  requests = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Alice with one skill installed from the store and one she wrote. */
async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    const now = Date.now();
    const skillId = await ctx.db.insert("skills", {
      userId: "author",
      ...INSTALLED,
      enabled: true,
      status: "approved",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("skillInstalls", {
      userId: "alice",
      skillId,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("customSkills", {
      userId: "alice",
      ...CUSTOM,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return await ctx.db.insert("threads", {
      userId: "alice",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
    });
  });
  return { t, threadId, asAlice: t.withIdentity(alice) };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Send one message in the chat as this agent and run its reply. */
async function runTurn(
  { t, threadId, asAlice }: Setup,
  agentKey: string,
  skillsToLoad: string[],
) {
  fakeModel(skillsToLoad);
  await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey });
  const sent = await asAlice.mutation(api.messages.sendUserMessage, {
    threadId,
    content: "The walk-in is at 38F.",
  });
  await t.action(internal.inference.runAssistantTurn, {
    streamId: sent.streamId,
    userId: "alice",
  });
  const reply = await t.run((ctx) => ctx.db.get(sent.assistantId as Id<"messages">));
  return {
    offered: (requests[0].tools ?? []).map((tool) => tool.function.name).sort(),
    prompt: JSON.stringify(requests[0].messages),
    /** What the model read back from each load, in order. */
    loaded: (requests.at(-1)?.messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => JSON.stringify(message.content)),
    everythingSent: JSON.stringify(requests),
    reply,
  };
}

/** Text as it appears inside a JSON string. */
const inJson = (text: string) => JSON.stringify(text).slice(1, -1);

describe("built-in playbooks", () => {
  test("Equipment Help loads the playbook its prompt lists, then answers", async () => {
    const turn = await runTurn(await setup(), "starter:equipment-help", [PLAYBOOK]);
    expect(turn.prompt).toContain(PLAYBOOK);
    expect(turn.loaded).toHaveLength(1);
    expect(turn.loaded[0]).toContain(inJson(findBuiltinSkill(PLAYBOOK)!.instructions));
    expect(turn.reply).toMatchObject({
      status: "complete",
      content: "Check the door gasket first.",
      phases: [{ kind: "skill", name: PLAYBOOK, ok: true }],
    });
  }, 30_000);

  test("one asked for by its whole line in the prompt loads, and its chip has the name alone", async () => {
    const { description } = BUILTIN_SKILLS.find(({ name }) => name === PLAYBOOK)!;
    const line = `${PLAYBOOK}: ${description}`;
    const turn = await runTurn(await setup(), "starter:equipment-help", [line]);
    expect(turn.prompt).toContain(inJson(line));
    expect(turn.loaded[0]).toContain(inJson(findBuiltinSkill(PLAYBOOK)!.instructions));
    expect(turn.reply?.phases).toMatchObject([{ kind: "skill", name: PLAYBOOK, ok: true }]);
  }, 30_000);

  test("a custom skill named like a playbook never replaces it", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("customSkills").first())!;
      await ctx.db.patch(row._id, { name: PLAYBOOK.toUpperCase() });
    });
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, recipe);
    const turn = await runTurn(s, agentKey, [PLAYBOOK]);
    expect(turn.loaded[0]).toContain(inJson(findBuiltinSkill(PLAYBOOK)!.instructions));
    expect(turn.everythingSent).not.toContain(CUSTOM.instructions);
  });

  test("opening them adds load_skill and no other tool", async () => {
    const s = await setup();
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, recipe);
    const turn = await runTurn(s, agentKey, []);
    expect(turn.offered).toEqual([
      "askUserQuestion",
      "calculate",
      "calculateBatch",
      "load_skill",
    ]);
  });
});

describe("the user's own skills", () => {
  test("an agent that names none is not told about them and cannot load them", async () => {
    const s = await setup();
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, recipe);
    const turn = await runTurn(s, agentKey, [INSTALLED.name, CUSTOM.name]);
    expect(turn.prompt).not.toContain(INSTALLED.name);
    expect(turn.prompt).not.toContain(CUSTOM.name);
    expect(turn.loaded).toHaveLength(2);
    for (const result of turn.loaded) expect(result).toContain("no skill by that name");
    expect(turn.everythingSent).not.toContain(INSTALLED.instructions);
    expect(turn.everythingSent).not.toContain(CUSTOM.instructions);
  });

  test("a skill mentioned before the chat switched to the agent stays out", async () => {
    const s = await setup();
    const install = await s.t.run((ctx) => ctx.db.query("skillInstalls").first());
    await s.asAlice.mutation(api.messages.sendUserMessage, {
      threadId: s.threadId,
      content: "Cost the new menu.",
      skills: [{ installId: install!._id, name: INSTALLED.name }],
    });
    vi.setSystemTime(Date.now() + 60_000);
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, recipe);
    const turn = await runTurn(s, agentKey, [INSTALLED.name]);
    expect(turn.prompt).toContain("Cost the new menu.");
    expect(turn.loaded[0]).toContain("no skill by that name");
    expect(turn.everythingSent).not.toContain(INSTALLED.instructions);
  });

  test("an agent that names the installed skill gets it and still not the custom one", async () => {
    const s = await setup();
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, {
      ...recipe,
      skills: [INSTALLED.name],
    });
    const turn = await runTurn(s, agentKey, [CUSTOM.name]);
    expect(turn.prompt).toContain(INSTALLED.instructions);
    expect(turn.loaded[0]).toContain("no skill by that name");
    expect(turn.everythingSent).not.toContain(CUSTOM.instructions);
  });

  test("an agent that names the custom skill gets it and still not the installed one", async () => {
    const s = await setup();
    const agentKey = await s.asAlice.mutation(api.agents.createAgent, {
      ...recipe,
      skills: [CUSTOM.name],
    });
    const turn = await runTurn(s, agentKey, [INSTALLED.name]);
    expect(turn.prompt).toContain(CUSTOM.instructions);
    expect(turn.loaded[0]).toContain("no skill by that name");
    expect(turn.everythingSent).not.toContain(INSTALLED.instructions);
  });
});
