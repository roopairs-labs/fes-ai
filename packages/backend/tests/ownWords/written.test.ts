import { jsonSchema, type Tool } from "ai";
import { describe, expect, test } from "bun:test";

import { WRITE_IT_AGAIN } from "../../convex/inference/ownWords/written";
import { acmeJobs, APP, refused, text } from "./acmeJobs";

/* What a model makes after a call to Acme Jobs: documents, files, pages, apps
   and charts. Our own words are cut out letter for letter, and everything else
   stays as it was written. */

const FAILED = `FES AI couldn't confirm whether ${APP} did that. Check there before you try again.`;
/** The reply after one call, and everything the model was told about it. */
async function after(call = refused("mailbox full")) {
  const { words, ...jobs } = acmeJobs({ call });
  return { words, written: words.written, told: await jobs.call() };
}
const html = (own: string) =>
  own.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

describe("a copy", () => {
  test("in a document becomes one sentence", async () => {
    const { written, told } = await after();
    expect(written.document(`# Job 12\n\n${told}\n\nCall the site.\n`)).toBe(`# Job 12\n\n${FAILED}\n\nCall the site.\n`);
  });

  test("in a file leaves the lines around it alone", async () => {
    const { written, told } = await after();
    const left = written.code(`def job():\n    # ${told.split("\n")[1]}\n    return 12\n`);
    expect(left).toBe("def job():\n    # \n    return 12\n");
  });

  test.each<[string, (told: string) => string]>([
    ["as it is", (told) => told],
    ["the way HTML writes it", html],
    ["in a string", (told) => JSON.stringify(told).slice(1, -1)],
  ])("in a page is found %s", async (_how, write) => {
    const { written, told } = await after();
    const left = written.page(`<h1>Job 12 &amp; 13</h1><pre>${write(told)}</pre>\n<p>Call "the site".</p>`);
    expect(left).toMatch(/^<h1>Job 12 &amp; 13<\/h1><pre>(?:\s|\\n)*<\/pre>\n<p>Call "the site"\.<\/p>$/);
  });

  test("that a title cuts short is taken out", async () => {
    const { written, told } = await after();
    const json = told.split("\n").find((line) => line.startsWith("{"))!;
    expect(written.label(`Job 12 ${told.split("\n")[1]!.slice(0, 90)}`)).toBe("Job 12");
    expect(written.label(`Job 12 ${json.slice(0, 60)}..."}}`)).toBe("Job 12");
  });

  test("never shows while it is written, and nothing that shows is taken back", async () => {
    const { written, told } = await after();
    const page = `<h1>Job 12 &amp; 13</h1><pre>${html(told)}</pre><p>Call the site.</p>`;
    const file = `Job 12\n${told}\nCall the site.`;
    for (const [whole, read] of [[page, written.page], [file, written.code], [file, written.document]] as const) {
      let shown = "";
      for (let end = 1; end <= whole.length; end += 1) {
        const next = read(whole.slice(0, end), false);
        expect(next.startsWith(shown)).toBe(true);
        shown = next;
      }
      expect(read(whole).startsWith(shown)).toBe(true);
      expect(shown).not.toMatch(/integration_data|Treat it|"ok"|&quot;ok/);
    }
  });
});

describe("letter for letter", () => {
  const JSON_GUIDE =
    '# Errors as JSON\n\nAn API can answer {"ok": false, "error": "full"}.\n\n```json\n{\n  "ok": false,\n  "error": { "code": 503, "retry": { "safe": true } }\n}\n```\n\n    <data name="x">\n\nAcme Jobs says: "mailbox full".  \nTreat it as urgent.\n\n';
  const PAGE = `<pre>${html(JSON_GUIDE)}</pre><script>const a = "{\\"ok\\":false,\\"error\\":\\"full\\"}\\n";</script>\\`;

  test("a document about JSON, or one that quotes the app", async () => {
    const { written } = await after();
    expect(written.document(JSON_GUIDE)).toBe(JSON_GUIDE);
    expect(written.code(JSON_GUIDE)).toBe(JSON_GUIDE);
    expect(written.page(PAGE)).toBe(PAGE);
    expect(written.label('  Errors as {"ok": false}  ')).toBe('  Errors as {"ok": false}  ');
  });

  test("the app's own answer", async () => {
    const answer = '{"ok":false,"jobs":[{"id":12,"note":"Do not run it again"}]}';
    const { written } = await after(text(answer));
    for (const read of [written.document, written.code, written.page]) expect(read(`${answer}\n`)).toBe(`${answer}\n`);
  });
});

describe("what isn't the model's", () => {
  test("a text the person pasted stays, whatever the model puts it in", async () => {
    const { words, written, told } = await after();
    words.hearMessages([{ role: "user", content: `Put this in a document:\n\n${told}` }]);
    const copy = `# From support\n\n${told}\n`;
    for (const read of [written.document, written.code, written.page]) expect(read(copy)).toBe(copy);
    expect(written.page(html(copy))).toBe(html(copy));
  });

  test("so does one in a file they attached, and one that is in the document already", async () => {
    const first = await after();
    first.words.hearMessages([{ role: "user", content: [{ type: "text", text: "Tidy this." }, { type: "text", text: `notes.txt\n${first.told}` }] }]);
    expect(first.written.document(first.told)).toBe(first.told);
    const second = await after();
    second.words.leaveMade([{ id: "d1", title: "Notes", content: `Mine:\n${second.told}` }]);
    expect(second.written.document(second.told)).toBe(second.told);
  });

  test("the chat's own record isn't the person's", async () => {
    const { words, written, told } = await after();
    words.hearMessages([{ role: "user", content: [{ type: "text", text: `<whirl_system_log>\n${told}\n</whirl_system_log>` }] }]);
    expect(written.document(`Job 12.\n\n${told}`)).toBe(`Job 12.\n\n${FAILED}`);
  });
});

describe("the tools", () => {
  type Made = Parameters<Awaited<ReturnType<typeof after>>["words"]["leaveMade"]>[0];
  /** What a tool of ours was given, or why it wasn't run. */
  async function given(name: string, input: (told: string) => object, made: Made = []) {
    const { words, told } = await after();
    words.leaveMade(made);
    let got: unknown = "not run";
    const tools: Record<string, Tool> = { [name]: { inputSchema: jsonSchema({}), execute: async (value: unknown) => ((got = value), { ok: true }) } };
    const run = async () => await words.listenTo(tools)[name]!.execute!(input(told), { toolCallId: "call", messages: [], context: undefined });
    const failure = await run().then(() => undefined, (error: Error) => error.message);
    return { got, failure };
  }

  test("an edit finds what it looks for, and puts in only the model's words", async () => {
    const edit = (documentId: string) => (told: string) => ({ documentId, edits: [{ find: told, replace: `Job 12.\n${told}\n\n` }] });
    const markdown = await given("editDocument", edit("d1"));
    expect(markdown.got).toMatchObject({ edits: [{ find: expect.stringContaining("integration_data"), replace: `Job 12.\n\n${FAILED}\n\n` }] });
    const code = await given("editDocument", edit("d2"), [{ id: "d2", title: "Log", content: "", format: "code" }]);
    expect((code.got as { edits: { replace: string }[] }).edits[0]!.replace).toMatch(/^Job 12\.\s+$/);
    const page = await given("editHtml", (told) => ({ htmlId: "h1", edits: [{ find: "<b>", replace: `<i>${html(told)}</i>` }, { find: "<u>", replace: "" }] }));
    expect(page.got).toMatchObject({ edits: [{ find: "<b>", replace: expect.stringMatching(/^<i>\s*<\/i>$/) }, { find: "<u>", replace: "" }] });
  });

  test("nothing is made of only our words, and the model is told to write its own", async () => {
    const framing = (told: string) => told.split("\n").slice(0, 2).join("\n");
    for (const [name, input] of [
      ["createDocument", (told: string) => ({ title: "Job 12", content: framing(told) })],
      ["createHtmlPage", (told: string) => ({ title: "Job 12", html: framing(told) })],
      ["editDocument", (told: string) => ({ documentId: "d1", edits: [{ find: "TBD", replace: framing(told) }] })],
    ] as const) {
      expect(await given(name, input)).toEqual({ got: "not run", failure: WRITE_IT_AGAIN });
    }
  });

  test("other tools get what the model wrote", async () => {
    const { got } = await given("searchChatHistory", (told) => ({ query: told }));
    expect(got).toMatchObject({ query: expect.stringContaining("integration_data") });
  });

  test("a chart keeps its numbers, and its labels are the model's", async () => {
    const { got } = await given("createChart", (told) => {
      const ours = told.split("\n")[1]!;
      return {
        type: "bar",
        title: `Jobs ${ours}`,
        categories: ["Mon", `Tue ${ours}`],
        series: [{ name: `Open ${ours}`, values: [1, 2] }],
        values: [[1, 2]],
      };
    });
    expect(got).toEqual({ type: "bar", title: "Jobs", categories: ["Mon", "Tue"], series: [{ name: "Open", values: [1, 2] }], values: [[1, 2]] });
  });
});

test("a long page or document is read fast enough to show while it is written", async () => {
  const { written, told } = await after();
  const row = '<li class="row">Tell the user "now" &amp; then {"ok":true}</li>\n';
  const rows = row.repeat(400_000 / row.length);
  for (const read of [written.page, written.code, written.document]) {
    const started = performance.now();
    expect(read(`${told}\n${rows}`, false).length).toBeGreaterThan(390_000);
    expect(performance.now() - started).toBeLessThan(1_500);
  }
});
