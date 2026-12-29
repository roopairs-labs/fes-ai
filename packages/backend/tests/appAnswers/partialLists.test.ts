import { describe, expect, test } from "bun:test";

import { connect, orders } from "./fakeApp";

/* A count or a total from a list that isn't all there always says so. */

const { rows } = orders(320);
const page = (from: number, to: number) => rows.slice(from, to);

const PARTIAL: [string, unknown, object?][] = [
  ["a flag", { orders: page(0, 100), has_more: true }],
  ["a next cursor", { orders: page(0, 87), response_metadata: { next_cursor: "dXNlcg" } }],
  ["a link to the next page", { data: page(0, 87), links: { next: "https://orders.example.com/?page=2" } }],
  ["a page token", { orders: page(0, 87), nextPageToken: "p2" }],
  ["a higher total", { orders: page(0, 87), total_count: 320 }],
  ["a total beside a limit", { orders: page(0, 87), total: 320, limit: 87 }],
  ["more pages", { orders: page(0, 87), meta: { pagination: { current_page: 1, total_pages: 4 } } }],
  ["rows before it", { orders: page(200, 287), paging: { offset: 200, limit: 100 } }],
  ["a list that isn't done", { totalSize: 320, done: false, records: page(0, 87) }],
  ["its last page flag", { values: page(0, 87), isLast: false }],
  ["a cut", { data: { orders: page(0, 87), truncated: true } }],
  ["only a cursor", { orders: page(0, 87), cursor: "abc" }],
  ["only a cursor, on a short page", { orders: page(0, 15), cursor: "abc" }],
  ["a cursor under paging", { orders: page(0, 87), paging: { cursor: "abc" } }],
  ["a place to go on after", { data: page(0, 87), paging: { cursors: { before: "a", after: "b" } } }],
  ["an end cursor alone", { orders: page(0, 87), end_cursor: "abc" }],
  ["an end cursor and no word on a next page", { orders: page(0, 87), pageInfo: { endCursor: "abc" } }],
  ["a key to go on from", { orders: page(0, 87), LastEvaluatedKey: "wo-87" }],
  ["more pages, in one word", { orders: page(0, 87), hasMorePages: true }],
  ["more pages, in three", { orders: page(0, 87), has_more_pages: true }],
  ["one word", { orders: page(0, 87), more: true }],
  ["a number for a flag", { orders: page(0, 87), has_more: 1 }],
  ["the number of the last page", { data: page(0, 87), current_page: 1, last_page: 4 }],
  ["a total by the list's name", { orders: page(0, 87), total_orders: 320 }],
  ["a count by the list's name", { orders: page(0, 87), order_count: 320 }],
  ["a total with a value of its own", { hits: { total: { value: 320 }, orders: page(0, 87) } }],
  ["how many are left", { orders: page(0, 87), remaining: 233 }],
  ["an unfinished list", { orders: page(0, 87), complete: false }],
  ["a call for a later page", { orders: page(200, 287) }, { page: 3 }],
  ["pages in one answer, the last with a next", { pages: [{ orders: page(0, 50), next_cursor: "a" }, { orders: page(50, 99), next_cursor: "b" }] }],
];

describe.each(PARTIAL)("a partial list, known by %s", (_name, answer, args) => {
  test("is called partial at first sight, and with every count, total and page", async () => {
    const app = connect([answer as object]);
    const { notes, block } = await app.call(args);
    expect(notes).toContain("PARTIAL LIST.");
    const list = /- (\S*(?:orders|data|records|values)): /.exec(block)![1];
    for (const query of [
      { work: "count" as const },
      { work: "count" as const, groupBy: "status" },
      { work: "sum" as const, field: "amount" },
      { work: "sum" as const, field: "amount", where: [{ field: "status", is: "equals" as const, value: "Open" }] },
      { work: "rows" as const },
    ]) {
      const result = await app.read({ ...query, list });
      expect(result.data.complete).toBe(false);
      expect(result.notes).toContain("PARTIAL LIST.");
    }
    expect((await app.read({ work: "text" })).notes).toContain("PARTIAL LIST.");
  });
});

test("a short page is marked too, though all of it fits", async () => {
  const { block, notes } = await connect([{ orders: page(0, 3), has_more: true }]).call();
  expect(block).toStartWith(JSON.stringify({ orders: page(0, 3), has_more: true }));
  expect(notes).toContain("PARTIAL LIST.");
});

test("the numbers say how much is missing", async () => {
  const { notes } = await connect([{ orders: page(0, 87), total_count: 320 }]).call();
  expect(notes).toContain("it says it has 320 and sent 87");
});

test.each([
  ["a round number of rows", { orders: page(0, 100) }, {}],
  ["as many rows as the app sends at once", { orders: page(0, 87), limit: 87 }, {}],
  ["a word about pages that nobody here knows", { orders: page(0, 87), pageHandle: "abc" }, {}],
  ["as many rows as the call asked for", { orders: page(0, 87) }, { max: 87 }],
])("%s may not be all of them", async (_name, answer, args) => {
  const app = connect([answer]);
  expect((await app.call(args)).notes).toContain("so there may be more");
  const { data, notes } = await app.read({ work: "count" });
  expect(data.complete).toBe("unknown");
  expect(notes).toContain("so there may be more");
});

test.each([
  ["no word about more", { orders: page(0, 87) }],
  ["a flag that says so", { orders: page(0, 100), has_more: false }],
  ["no next page", { orders: page(0, 100), next_cursor: null }],
  ["an end cursor on the last page", { orders: page(0, 87), pageInfo: { endCursor: "abc", hasNextPage: false } }],
  ["a cursor for where it starts", { orders: page(0, 87), pageInfo: { startCursor: "abc" } }],
  ["room for more on its page", { orders: page(0, 87), page: 1, per_page: 100 }],
  ["nothing more to give", { orders: page(0, 87), more: false, cursor: "abc" }],
  ["the same total", { orders: page(0, 100), total: 100, limit: 100 }],
  ["a money total that is higher", { orders: page(0, 87), total: 4821 }],
  ["rows with a next of their own", { orders: page(0, 87).map((row) => ({ ...row, next: "wo-9", done: false })) }],
])("a list with %s is whole", async (_name, answer) => {
  const app = connect([answer]);
  await app.call();
  expect((await app.read({ work: "count" })).data.complete).toBe(true);
});

test("pages in one answer that overlap count each row once, and are whole when the total fits", async () => {
  const app = connect([
    { pages: [{ orders: page(0, 160), total_count: 320 }, { orders: page(150, 320), total_count: 320 }] },
  ]);
  await app.call();
  const { data, notes } = await app.read({ work: "sum", field: "amount", list: "pages[].orders" });
  expect(data).toMatchObject({ complete: true, totals: [{ sum: orders(320).total, rows: 320 }] });
  expect(notes).toContain("The app sent 10 rows twice");
});

test("equal rows without an id are two things, and a changed row is reported", async () => {
  const coffee = { item: "Coffee", amount: 5 };
  const app = connect([{ lines: Array.from({ length: 13 }, () => coffee) }, { orders: [...page(0, 12), { ...rows[3], status: "Closed" }] }]);
  await app.call();
  expect((await app.read({ work: "sum", field: "amount" })).data.totals).toEqual([{ sum: "65", rows: 13 }]);
  await app.call();
  const counted = await app.read({ work: "count" });
  expect(counted.data.count).toBe(13);
  expect(counted.notes).toContain("1 row has the id of an earlier row");
  expect((await app.read({ work: "count", uniqueBy: "id" })).data.count).toBe(12);
});

test("the same part on two orders is two lines, and both are paid for", async () => {
  const line = { id: "part-7", amount: 12.5 };
  const app = connect([{ orders: page(0, 15).map((row) => ({ ...row, lines: [line] })) }]);
  await app.call();
  const { data, notes } = await app.read({ work: "sum", field: "amount", list: "orders[].lines" });
  expect(data).toMatchObject({ complete: true, totals: [{ sum: "187.5", rows: 15 }] });
  expect(notes).not.toContain("twice");
});

test("ids that JSON rounded don't make two rows one", async () => {
  const list = Array.from({ length: 12 }, (_, index) => `{"id":90071992547409930${String(index).padStart(2, "0")},"amount":1}`);
  const app = connect([{ pages: [] }, { texts: [`[${list.slice(0, 6).join(",")}]`, `[${list.slice(6).join(",")}]`] }]);
  await app.call();
  await app.call();
  expect((await app.read({ work: "count" })).data.count).toBe(12);
});

describe("an answer that can't be read as a list", () => {
  test.each([["broken JSON", 400], ["short broken JSON", 3]])("%s is never counted", async (_name, count) => {
    const text = JSON.stringify({ orders: orders(count).rows }).slice(0, -30);
    const app = connect([{ texts: [text] }]);
    const { notes } = await app.call();
    expect(notes).toContain("The app's answer isn't complete JSON");
    if (count < 10) return;
    expect(await app.readRaw({ work: "count" })).toContain("This answer has no list to count or add up.");
    const tail = await app.read({ work: "text", start: 16_000 });
    expect(tail.block).toBe(text.slice(16_000, 32_000));
    expect(tail.notes).toContain("isn't complete JSON");
  });

  test("plain text can be read to its end, and not counted", async () => {
    const text = Array.from({ length: 1500 }, (_, index) => `Line ${index}: fryer cleaned`).join("\n");
    const app = connect([{ texts: [text] }]);
    const { block, notes } = await app.call();
    expect(block).toBe(text.slice(0, 16_000));
    expect(notes).toContain("isn't a list that FES AI can count");
    const pages = [block];
    for (let start = 16_000; start < text.length; start += 16_000) pages.push((await app.read({ work: "text", start })).block);
    expect(pages.join("")).toBe(text);
    expect(await app.readRaw({ work: "sum", field: "Line" })).toContain("Nothing was worked out.");
  });
});

test("a list in several text parts, on lines, or only in machine form is read too", async () => {
  const twelve = page(0, 12);
  for (const answer of [
    { texts: twelve.map((row) => JSON.stringify(row)) },
    { texts: [twelve.map((row) => JSON.stringify(row)).join("\n")] },
    { result: { content: [{ type: "text", text: "Found 12 orders" }], structuredContent: { orders: twelve } } },
  ]) {
    const app = connect([answer]);
    await app.call();
    expect((await app.read({ work: "count" })).data).toMatchObject({ count: 12, complete: true });
  }
});

test("a part nobody can read makes the list partial", async () => {
  const content = [{ type: "text", text: JSON.stringify({ orders: page(0, 12) }) }, { type: "resource", resource: {} }];
  expect((await connect([{ result: { content } }]).call()).notes).toContain("PARTIAL LIST.");
});
