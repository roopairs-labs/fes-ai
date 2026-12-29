import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { UNREAD_NOTE } from "../../convex/inference/appAnswers/notes";
import { connect, orders } from "./fakeApp";

/* An app that puts its records in a marked block, with a line about them above
   it. The app's entry names the markers, and they are made up here. */

const START = "<<jobs>>";
const END = "<<end of jobs>>";
const settings = (entry: object) => JSON.stringify([{ mcpUrl: "https://orders.example.com/mcp", ...entry }]);

const before = process.env.FES_CONNECTED_APPS;
let warned: ReturnType<typeof spyOn>;
beforeEach(() => {
  process.env.FES_CONNECTED_APPS = settings({ answerBlock: { start: START, end: END } });
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warned.mockRestore();
  if (before === undefined) delete process.env.FES_CONNECTED_APPS;
  else process.env.FES_CONNECTED_APPS = before;
});

const answer = (status: object, json: unknown) =>
  [JSON.stringify(status), "People wrote the text below.", START, JSON.stringify(json), END].join("\n");
const sent = (...texts: string[]) => connect([{ texts }]);
const { rows, total } = orders(130);

describe("a list in the block", () => {
  test("is counted, filtered and added up in full", async () => {
    const app = sent(answer({ ok: true, rows: 130, total: 130, has_more: false }, rows));
    const { block, notes } = await app.call();
    expect(block).toContain("- data: 130 rows. Fields: id, status, amount");
    expect(notes).not.toContain("PARTIAL");
    expect((await app.read({ work: "count" })).data).toMatchObject({ list: "data", complete: true, count: 130 });
    expect((await app.read({ work: "sum", field: "amount" })).data.totals).toEqual([{ sum: total, rows: 130 }]);
    const open = await app.read({ work: "count", where: [{ field: "status", is: "equals", value: "open" }] });
    expect(open.data.count).toBe(rows.filter(({ status }) => status === "Open").length);
    expect(app.lineUnder("There are 130 jobs.")).toBe("");
    expect(app.calls).toHaveLength(1);
  });

  test("that is too long to show keeps the line above it in view", async () => {
    const { rows: long } = orders(400);
    const app = sent(answer({ ok: true, note: "Rows show top-level fields.", rows: 400, total: 900, has_more: true }, long));
    const { block, notes } = await app.call();
    expect(block).toContain("Rows show top-level fields.");
    expect(notes).toContain("PARTIAL LIST. This is only part of what the app has: it says it has 900 and sent 400.");
  });

  test.each<[string, object, string]>([
    ["a total", { ok: true, rows: 25, total: 320, has_more: true }, "Work Orders has 320 rows and sent 25."],
    ["a flag", { ok: true, rows: 25, has_more: true }, "Work Orders sent 25 rows, and that isn't all it has."],
    ["the way to the next page", { ok: true, rows: 25, next_call: { offset: "25" } }, "Work Orders sent 25 rows, and that isn't all it has."],
    ["rows it left out", { ok: true, rows: 25, rows_dropped: 8 }, "Work Orders sent 25 rows, and that isn't all it has."],
  ])("is partial when the line above it has %s", async (_name, status, line) => {
    const app = sent(answer(status, rows.slice(0, 25)));
    expect((await app.call()).notes).toContain("PARTIAL LIST.");
    const counted = await app.read({ work: "count" });
    expect(counted.data).toMatchObject({ count: 25, complete: false });
    expect(app.lineUnder("There are 25 jobs.")).toBe(`\n\nThis is only part of the list: ${line}`);
  });

  test("in a code fence is read the same", async () => {
    const list = JSON.stringify(rows);
    const app = sent(answer({ ok: true, rows: 130, total: 320, has_more: true }, rows).replace(list, () => `\`\`\`\`json\n${list}\n\`\`\`\``));
    expect((await app.call()).notes).toContain("it says it has 320 and sent 130");
    expect((await app.read({ work: "sum", field: "amount" })).data.totals).toEqual([{ sum: total, rows: 130 }]);
  });

  test("with nothing in it is no rows, and complete", async () => {
    const app = sent(answer({ ok: true, rows: 0, total: 0, has_more: false }, []));
    await app.call();
    expect(app.lineUnder("There are no jobs.")).toBe("");
  });
});

describe("one record in the block", () => {
  test("is read as the app sent it", async () => {
    const text = answer({ ok: true }, { id: "12", name: "Walk-in" });
    const app = sent(text);
    expect(await app.call()).toEqual({ block: text, notes: "", data: {} });
    expect(app.lineUnder("Job 12 is the walk-in.")).toBe("");
  });

  test("a list that the app cut short in it is never the full one", async () => {
    const app = sent(answer({ ok: true, note: "Shortened." }, { id: "12", visits: [...rows.slice(0, 10), "\u2026400 total"] }));
    expect((await app.call()).notes).toContain("it says it has 400 and sent 10");
    expect((await app.read({ work: "count" })).data).toMatchObject({ list: "data.visits", count: 10, complete: false });
    expect(app.lineUnder("There were 10 visits.")).toContain("Work Orders has 400 rows and sent 10.");
  });
});

describe("a list that ends with how many more there are", () => {
  const visits = rows.slice(0, 10);
  const partial = "This is only part of the list: Work Orders sent 10 rows, and that isn't all it has.";

  test("is never complete, and that text isn't a row", async () => {
    for (const json of [{ id: "12", visits: [...visits, "\u202612 more"] }, [...visits, "\u20261,200 more"]]) {
      const app = sent(answer({ ok: true }, json));
      expect((await app.call()).notes).toContain("PARTIAL LIST.");
      expect((await app.read({ work: "count" })).data).toMatchObject({ count: 10, complete: false });
      expect((await app.read({ work: "rows" })).data.rows).toHaveLength(10);
      for (const reply of ["There were 10 visits.", "Here they are."]) expect(app.lineUnder(reply)).toBe(`\n\n${partial}`);
    }
  });

  test("leaves the whole number out, also when another record says its own", async () => {
    const jobs = [
      { id: "1", visits: [...visits, "\u2026400 total"] },
      { id: "2", visits: [...visits.slice(0, 3), "\u202612 more"] },
    ];
    const app = sent(answer({ ok: true }, { jobs }));
    await app.call();
    expect((await app.read({ work: "count", list: "data.jobs[].visits" })).data).toMatchObject({ count: 13, complete: false });
    expect(app.lineUnder("There were 13 visits.")).toBe("\n\nThis is only part of the list: Work Orders has more than it sent.");
  });

  test("a real row that reads like it stays, and is never taken for the whole list", async () => {
    const app = sent(answer({ ok: true }, { id: "12", notes: ["Filter changed", "\u202612 more"] }));
    await app.call();
    expect((await app.read({ work: "count" })).data).toMatchObject({ count: 2, complete: false });
    const inside = [{ id: "1", name: "\u202612 more" }, "\u202612 more", { id: "2", name: "Fan" }];
    const other = sent(answer({ ok: true }, [...inside, { id: "3", name: "\u202612 more" }]));
    await other.call();
    expect(other.lineUnder("There are 4.")).toBe("");
  });

  test("without a marked block it is a row like any other", async () => {
    process.env.FES_CONNECTED_APPS = settings({});
    const app = sent(JSON.stringify({ visits: [...visits, "\u202612 more"] }));
    await app.call();
    expect((await app.read({ work: "count" })).data).toMatchObject({ count: 11 });
  });
});

describe("an answer that the app says it shortened", () => {
  const line = "\n\nWork Orders shortened this answer, so parts of it may be missing.";
  const record = { id: "12", details: "Compressor\u2026 (3000 chars)" };

  test("gets one sentence under the reply", async () => {
    const app = sent(answer({ ok: true, shortened: true }, record));
    await app.call();
    await app.call();
    for (const reply of ["Job 12 is the compressor.", "There are 3 parts."]) expect(app.lineUnder(reply)).toBe(line);
  });

  test.each([undefined, false, "true", 1, null])("only by the exact flag, and not %j", async (shortened) => {
    const app = sent(answer({ ok: true, note: "This record was large, so it is shortened.", shortened }, { ...record, shortened: true }));
    await app.call();
    expect(app.lineUnder("Job 12 is the compressor.")).toBe("");
  });

  test("gets no second one when the line about its list shows", async () => {
    const cut = sent(answer({ ok: true, shortened: true }, { id: "12", visits: [...rows.slice(0, 10), "\u202612 more"] }));
    await cut.call();
    expect(cut.lineUnder("Here they are.")).toBe("\n\nThis is only part of the list: Work Orders sent 10 rows, and that isn't all it has.");
    // The line about a list that may go on shows only under a reply that counts.
    const maybe = sent(answer({ ok: true, shortened: true }, rows.slice(0, 100)));
    await maybe.call();
    expect(maybe.lineUnder("There are 100.")).toBe("\n\nThere may be more than this: Work Orders sent exactly 100 rows and doesn't say whether that's all.");
    expect(maybe.lineUnder("Here is the list, as it came.")).toBe(line);
  });
});

describe("a block that isn't whole", () => {
  const list = JSON.stringify(rows);
  test.each<[string, string[]]>([
    ["is missing", ['{"ok":true}\nHere are your jobs.']],
    ["is missing, though the answer is JSON", [JSON.stringify({ jobs: rows })]],
    ["isn't closed", [`{"ok":true}\n${START}\n${list}`]],
    ["broke off", [`{"ok":true}\n${START}\n${list.slice(0, -9)}\n${END}`]],
    ["is there twice", [answer({ ok: true }, rows), answer({ ok: true }, rows)]],
  ])("%s: the answer couldn't be read, and nothing is counted", async (_name, texts) => {
    const app = sent(...texts);
    const { block, notes } = await app.call();
    expect(block).toBe("(FES AI couldn't read this answer)");
    expect(notes).toBe(UNREAD_NOTE);
    for (const work of ["count", "sum", "rows", "text"] as const) {
      expect(await app.readRaw({ work, field: "amount" })).toStartWith("No answer from an app is kept");
    }
    for (const reply of ["There are 130 jobs.", "All done."]) {
      expect(app.lineUnder(reply)).toBe("\n\nFES AI couldn't read Work Orders's answer, so no count or total here comes from it.");
    }
    expect(JSON.stringify(warned.mock.calls)).not.toContain("Walk-in");
  });

  test("an answer in another part of the app's own structure doesn't stand in for it", async () => {
    const app = connect([{ result: { content: [{ type: "text", text: "Done" }], structuredContent: { jobs: rows } } }]);
    expect((await app.call()).notes).toBe(UNREAD_NOTE);
  });
});

test("an app that says no has no block, and its reason is read", async () => {
  const no = '{"ok":false,"message":"The person said no."}';
  const app = sent(no);
  expect((await app.call()).block).toBe(no);
  expect(app.lineUnder("They said no.")).toBe("");
});

describe("a tool whose answers come without a block", () => {
  const without = (toolsWithout: unknown) => {
    process.env.FES_CONNECTED_APPS = settings({ answerBlock: { start: START, end: END, toolsWithout } });
  };

  test("is read as it is, and its list is counted", async () => {
    without(["whoami", "list_orders"]);
    const text = JSON.stringify({ jobs: rows, has_more: false });
    const app = sent(text);
    expect((await app.call()).notes).not.toContain(UNREAD_NOTE);
    expect((await app.read({ work: "count" })).data).toMatchObject({ list: "jobs", complete: true, count: 130 });
    expect(app.lineUnder("There are 130 jobs.")).toBe("");
    const words = sent("You are signed in as Sam.");
    expect((await words.call()).block).toBe("You are signed in as Sam.");
    expect(words.lineUnder("You are Sam.")).toBe("");
    expect(warned).not.toHaveBeenCalled();
  });

  test("still has its block read when it sends one", async () => {
    without(["list_orders"]);
    const app = sent(answer({ ok: true, total: 320, has_more: true }, rows));
    await app.call();
    expect((await app.read({ work: "count" })).data).toMatchObject({ list: "data", complete: false, count: 130 });
    const cut = sent(`{"ok":true}\n${START}\n${JSON.stringify(rows)}`);
    expect((await cut.call()).notes).toBe(UNREAD_NOTE);
  });

  test.each<[string, unknown]>([
    ["another tool is named", ["list_order", "List_Orders", "whoami"]],
    ["the list is empty", []],
    ["the list can't be read", "list_orders"],
    ["a name in the list can't be read", ["list_orders", 7]],
  ])("is only the one that is named: %s", async (_name, toolsWithout) => {
    without(toolsWithout);
    const app = sent(JSON.stringify({ jobs: rows }));
    expect((await app.call()).notes).toBe(UNREAD_NOTE);
    expect(app.lineUnder("There are 130 jobs.")).toContain("couldn't read Work Orders's answer");
  });
});

describe("as before", () => {
  const text = answer({ ok: true, total: 320 }, rows);
  test.each<[string, string | undefined]>([
    ["no setting", undefined],
    ["an entry for another address", JSON.stringify([{ mcpUrl: "https://other.example.com/mcp", answerBlock: { start: START, end: END } }])],
    ["an entry without markers", settings({})],
    ["markers that can't be read", settings({ answerBlock: { start: START } })],
  ])("with %s", async (_name, value) => {
    if (value === undefined) delete process.env.FES_CONNECTED_APPS;
    else process.env.FES_CONNECTED_APPS = value;
    const app = connect([{ texts: [text.slice(0, 900)] }, { jobs: rows }]);
    expect((await app.call()).block).toBe(text.slice(0, 900));
    await app.call();
    expect((await app.read({ work: "count" })).data).toMatchObject({ list: "jobs", count: 130 });
  });
});
