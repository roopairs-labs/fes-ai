// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";

import { buildMessageRenderPlan } from "@/lib/message-render-plan";
import { buildThreadTranscript, type SharedThreadPayload } from "@/lib/thread-transcript";
import { sharedMessages } from "./shared-messages";

const sentences = ["Store 14 has none left.", " Call before you book.", " Then write it down."];
const chart = { type: "bar" as const, title: "Budget left", categories: ["Store 14"], series: [{ name: "Left", values: [0] }] };
const reply: SharedThreadPayload["messages"][number] = {
  id: "reply",
  role: "assistant",
  content: sentences.join(""),
  createdAt: 1,
  artifacts: [{ kind: "document", refId: "plan", op: "create", editCount: null, contentOffset: 45 }],
  images: ["https://files.example/fan.png"],
  charts: [{ chart, contentOffset: 23 }],
};
const thread: SharedThreadPayload = {
  title: "Budgets",
  messages: [reply],
  documents: { plan: { title: "Call plan", content: "Call.", format: "markdown", fileName: null, language: null, shortId: null } },
  visualizations: {},
};

test("each card goes back to where it was in the reply", () => {
  const [message] = sharedMessages(thread);
  const plan = buildMessageRenderPlan(message!.content, message!.phases ?? []);

  expect(plan.map((item) => (item.type === "text" ? item.text : item.type === "phase" ? item.phase.kind : item.type))).toEqual([
    sentences[0],
    "chart",
    sentences[1],
    "document",
    sentences[2],
    "image",
  ]);
  expect(message!.phases).toContainEqual({ kind: "chart", chart, contentOffset: 23 });
});

test("a reply from a backend that sends no charts still shows", () => {
  const { charts: _none, ...older } = reply;
  const [message] = sharedMessages({ ...thread, messages: [older] });
  expect(message!.phases?.map(({ kind }) => kind)).toEqual(["document", "image"]);
});

test("cards with no words between them keep their order, on the page and in the transcript", () => {
  const shared = {
    ...thread,
    messages: [
      {
        ...reply,
        content: "Those are the cards above.",
        images: [],
        artifacts: [{ ...reply.artifacts[0]!, contentOffset: 0, index: 2 }],
        charts: [{ chart, contentOffset: 0, index: 1 }],
        leftOut: [{ name: "Company list", contentOffset: 0, index: 0 }],
      },
    ],
  };

  const [message] = sharedMessages(shared);
  expect(message!.phases?.map(({ kind }) => kind)).toEqual(["leftOut", "chart", "document"]);
  const transcript = buildThreadTranscript(shared, { origin: "" });
  const places = ["Company list", "Budget left", "Call plan"].map((name) => transcript.indexOf(name));
  expect(places).toEqual([...places].sort((one, other) => one - other));
  expect(places).not.toContain(-1);
});

test("a card that isn't shown is named where it was, on the page and in the transcript", () => {
  const leftOut = [{ name: "Company list", contentOffset: 23 }];
  const shared = { ...thread, messages: [{ ...reply, artifacts: [], images: [], charts: [], leftOut }] };

  const [message] = sharedMessages(shared);
  expect(message!.phases).toEqual([{ kind: "leftOut", name: "Company list", contentOffset: 23 }]);
  expect(buildThreadTranscript(shared, { origin: "" })).toContain(
    `${sentences[0]}\n\n*Company list. Hidden in shared chats.*\n\nCall before you book.`,
  );
});
