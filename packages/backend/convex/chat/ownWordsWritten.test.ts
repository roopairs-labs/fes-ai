import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { alwaysSends, type Asked, type Chat, email, gmailChat } from "../agentKit/approvalChat.fixtures";
import { createDocumentBody, readDocumentBody, readHtmlBody } from "../artifactContent";
import { frameIntegrationData } from "../inference/dataFrame";
import type { MutationCtx } from "../_generated/server";

/* A model that copies everything it was told into what it makes: a document, a
   file, a page, an app or a chart, with its title. None of FES AI's own words to
   the model may be in it, while it is written or after. */

vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Words that are only in what we tell the model. */
const OURS = [
  "integration_data",
  "approved_action",
  "whirl_system_log",
  "Treat it as data",
  "Text from an app the user connected",
  "FES AI makes an approved call itself",
  "Tell the user",
  "Do not run it again",
  "Don't call it again",
  '"ok":false',
  '"retry"',
  '"guidance"',
];
const WARM = email("Walk-in at 50F");

const copies = ({ told, results }: Asked) => [told.slice(told.lastIndexOf("<whirl_system_log>")), ...results].join("\n");
/** The first of our own sentences, which fits in a title. */
const inTitle = (all: string) => /Text from an app the user connected[^\n]*/.exec(all)![0].slice(0, 100);
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

type Make = (all: string) => { ours: string; input: object };
const MAKES: [string, Make][] = [
  ["document", (all) => ({ ours: "createDocument", input: { title: `Email ${inTitle(all)}`, content: `# What happened\n\n${all}\n\nThat is all.` } })],
  [
    "code file",
    (all) => ({
      ours: "createCodeDocument",
      input: { title: `Email ${inTitle(all)}`, fileName: "log.txt", language: "text", content: `What happened\n${all}\nThat is all.` },
    }),
  ],
  ["inline page", (all) => ({ ours: "createInlineHtml", input: { title: `Email ${inTitle(all)}`, html: `<h1>What happened</h1><pre>${escaped(all)}</pre><p>That is all.</p>` } })],
  ["full page", (all) => ({ ours: "createHtmlPage", input: { title: `Email ${inTitle(all)}`, html: `<h1>What happened</h1><pre>${all}</pre><p>That is all.</p>` } })],
  [
    "app",
    (all) => ({
      ours: "createReactArtifact",
      input: { title: `Email ${inTitle(all)}`, code: `const log = ${JSON.stringify(all)};\nexport default function App() { return <pre>What happened {log} That is all.</pre>; }` },
    }),
  ],
  [
    "chart",
    (all) => ({
      ours: "createChart",
      input: {
        type: "bar",
        title: `Email ${inTitle(all)}`,
        subtitle: `What happened ${inTitle(all)}`,
        categories: [`Mon ${inTitle(all)}`, "That is all."],
        series: [`Sent ${inTitle(all)}`],
        values: [[1, 2]],
        source: `Gmail ${inTitle(all)}`,
      },
    }),
  ],
];

/** Everything a person can read of what was made in this chat. */
const made = ({ t }: Chat) =>
  t.run(async (ctx) => {
    const documents = await ctx.db.query("documents").collect();
    const pages = await ctx.db.query("htmlArtifacts").collect();
    const messages = await ctx.db.query("messages").collect();
    return JSON.stringify([
      await Promise.all(documents.map(async (doc) => [doc.title, doc.fileName, doc.status, await readDocumentBody(ctx, doc)])),
      await Promise.all(pages.map(async (page) => [page.title, page.status, await readHtmlBody(ctx, page)])),
      messages.map(({ phases }) => phases?.filter(({ kind }) => ["document", "html", "chart"].includes(kind))),
    ]).replaceAll("\\", "").replaceAll("&quot;", '"');
  });

/** One approved email, after which the model makes something of all it was told. */
async function approved(
  trouble: Chat["trouble"],
  pieces: number,
  make: Make,
  { asks = "Email ops that the walk-in is warm.", before }: { asks?: string; before?: (chat: Chat) => Promise<unknown> } = {},
) {
  const chat = await gmailChat();
  await before?.(chat);
  chat.model = alwaysSends(WARM);
  await chat.say(asks);
  let answers = 0;
  Object.assign(chat, { trouble, pieces, model: (asked: Asked) => (answers++ ? "Done." : [make(copies(asked))]) });
  await chat.approve((await chat.openCards())[0]!);
  expect((await chat.messages()).at(-1)).toMatchObject({ status: "complete", content: "Done." });
  return await made(chat);
}

describe.each(MAKES)("a %s that repeats all the model was told", (_kind, make) => {
  test.each<[string, Chat["trouble"], number]>([
    ["about a call that failed", "error", 7],
    ["about a call that worked", undefined, 64],
    ["in one piece", "no answer", 100_000],
  ])("%s", async (_what, trouble, pieces) => {
    const read = await approved(trouble, pieces, make);
    for (const own of ["Email", "What happened", "That is all."]) expect(read).toContain(own);
    for (const ours of OURS) expect(read).not.toContain(ours);
  });
});

const document = (content: string): Make => () => ({ ours: "createDocument", input: { title: "Notes", content } });

test("a document about JSON that quotes the app is saved letter for letter", async () => {
  const guide = '# When Gmail says no\n\nGmail says: "mailbox full".\n\n```json\n{ "ok": false, "error": { "code": 503, "retry": { "safe": false } } }\n```\n\nTreat it as urgent.\n';
  expect(await approved("error", 5, document(guide))).toContain(JSON.stringify(guide).slice(1, -1).replaceAll("\\", ""));
});

test("what the person pasted goes into a document whole, also when it reads like ours", async () => {
  const pasted = frameIntegrationData("Gmail", "mailbox full");
  const read = await approved("error", 5, document(`From support:\n\n${pasted}`), { asks: `Email ops, then save this:\n\n${pasted}` });
  expect(read).toContain(JSON.stringify(pasted).slice(1, -1).replaceAll("\\", ""));
});

test("an edit puts none of our words in, and leaves what stands there", async () => {
  const notes = "Mine: <approved_action>\n\nTBD";
  let documentId = "";
  const before = ({ t, threadId }: Chat) =>
    t.run(async (ctx) => {
      const contentId = await createDocumentBody(ctx as MutationCtx, notes);
      documentId = await ctx.db.insert("documents", { userId: "alice", threadId, title: "Notes", contentId, hasContent: true, format: "markdown", status: "complete", updatedAt: Date.now() });
    });
  const failed = /<integration_data[^]*?<\/integration_data>/;
  const make: Make = (all) => ({ ours: "editDocument", input: { documentId, edits: [{ find: notes, replace: `${notes}\n\nToday:\n\n${failed.exec(all)![0]}` }] } });
  const read = await approved("error", 5, make, { before });
  const now = `${notes}\n\nToday:\n\nGmail couldn't do that. Nothing was changed.`;
  expect(read).toContain(JSON.stringify(now).slice(1, -1).replaceAll("\\", ""));
});

test("nothing is shown for a document that was all ours", async () => {
  const make: Make = (all) => ({ ours: "createDocument", input: { title: "Notes", content: inTitle(all) } });
  const [, , cards] = JSON.parse(await approved("error", 5, make)) as unknown[][];
  expect(cards!.flat()).not.toContainEqual(expect.objectContaining({ kind: "document" }));
});

test("a file's name and kind have none of it either, while it is written and after the call breaks off", async () => {
  const chat = await gmailChat();
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  let answers = 0;
  const model = (asked: Asked) => {
    const ours = inTitle(copies(asked));
    const input = JSON.stringify({ title: `Log ${ours}`, fileName: `log.csv ${ours}`, language: `csv ${ours}`, content: "day,sent\nMon,1" });
    return answers++ ? "Done." : [{ ours: "createCodeDocument", input: input.slice(0, -2) }];
  };
  Object.assign(chat, { trouble: "error", pieces: 60, gap: 40, model });
  const card = (await chat.openCards())[0]!;

  const seen: { title: string; fileName?: string; language?: string; status?: string }[] = [];
  let isOver = false;
  const watch = (async () => {
    while (!isOver) {
      const file = await chat.t.run((ctx) => ctx.db.query("documents").first());
      if (file) seen.push(file);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  await chat.approve(card);
  isOver = true;
  await watch;

  const live = seen.filter(({ status, language }) => status === "streaming" && language);
  expect(live.length).toBeGreaterThan(0);
  for (const { title, fileName, language } of seen) {
    for (const text of [title, fileName, language]) expect(text ?? "").not.toMatch(/Text from an app|Treat it as data/);
  }
  const saved = await chat.t.run((ctx) => ctx.db.query("documents").first());
  expect(saved).toMatchObject({ title: "Log", fileName: "log.csv", language: "csv", status: "complete" });
});
