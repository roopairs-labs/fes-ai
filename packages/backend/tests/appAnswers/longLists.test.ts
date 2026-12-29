import { describe, expect, test } from "bun:test";

import { MAX_MCP_BODY_BYTES } from "../../convex/inference/mcp";
import { connect, orders } from "./fakeApp";

/* A list from an app is counted, added up and filtered on every row it sent,
   whatever part of it fits in front of the model. */

const LIMIT = 16_000;

test("5 rows are read as they are, with nothing added", async () => {
  const { rows } = orders(5);
  const { block, notes } = await connect([{ orders: rows }]).call();
  expect(block).toBe(JSON.stringify({ orders: rows }));
  expect(notes).toBe("");
});

describe.each([207, 200, 5003, 5000])("%i rows", (count) => {
  const { rows, total } = orders(count);
  const app = () => connect([{ orders: rows, has_more: false }]);

  test("are shown as whole rows that fit, and the model is told not to count them", async () => {
    const { block, notes } = await app().call();
    const [json, names] = block.split("\n\nLists in the whole answer:\n");
    const shown = (JSON.parse(json) as { orders: unknown[] }).orders;
    expect(block.length).toBeLessThanOrEqual(LIMIT);
    expect(shown.length).toBeGreaterThan(50);
    expect(shown).toEqual(rows.slice(0, shown.length));
    expect(names).toStartWith(`- orders: ${count} rows. Fields: id, status, amount`);
    expect(notes).toContain("Don't count, add up or list from what you see here.");
    expect(notes).not.toContain("PARTIAL");
  });

  test("have the right count, total, filter and groups, from one call to the app", async () => {
    const orderApp = app();
    await orderApp.call();
    const counted = await orderApp.read({ work: "count" });
    expect(counted.data).toEqual({ list: "orders", complete: true, rowsFromApp: count, matching: count, count });
    const { data } = await orderApp.read({ work: "sum", field: "amount" });
    expect(data).toMatchObject({ complete: true, totals: [{ sum: total, rows: count }] });
    const open = rows.filter(({ status }) => status === "Open").length;
    const where = [{ field: "status", is: "equals" as const, value: "open" }];
    expect((await orderApp.read({ work: "count", where })).data.count).toBe(open);
    const groups = (await orderApp.read({ work: "count", groupBy: "status" })).data.counts as { group: string; count: number }[];
    expect(groups.find(({ group }) => group === "Open")?.count).toBe(open);
    expect(orderApp.calls).toHaveLength(1);
  });

  test("can all be listed, page by page", async () => {
    const orderApp = app();
    await orderApp.call();
    const seen: unknown[] = [];
    let start: number | null = 0;
    while (start !== null) {
      const raw = await orderApp.readRaw({ work: "rows", fields: ["id", "amount"], start });
      expect(raw.length).toBeLessThan(LIMIT + 1500);
      const { data } = await orderApp.read({ work: "rows", fields: ["id", "amount"], start });
      seen.push(...(data.rows ?? []));
      start = data.next as number | null;
    }
    expect(seen).toEqual(rows.map(({ id, amount }) => ({ id, amount })));
    expect(orderApp.calls).toHaveLength(1);
  });
});

test("the largest of 5,000 is found, and dates are compared by day", async () => {
  const { rows } = orders(5003);
  const app = connect([{ orders: [...rows, { ...rows[0], id: "wo-big", amount: 1234.57 }] }]);
  await app.call();
  const top = await app.read({ work: "rows", sortBy: "amount", descending: true, limit: 1 });
  expect(top.data.rows).toMatchObject([{ id: "wo-big" }]);
  const where = [{ field: "opened", is: "at_most" as const, value: "2026-01-15" }];
  const january = rows.filter(({ opened }) => opened.startsWith("2026-01")).length + 1;
  expect((await app.read({ work: "count", where })).data.count).toBe(january);
});

test("five long emails are five emails, and each can be read in full", async () => {
  const body = (index: number) => `Email ${index} says ${"hello again ".repeat(2000)}THE END ${index}`;
  const messages = Array.from({ length: 5 }, (_, index) => ({ id: `m${index}`, subject: `Subject ${index}`, body: body(index) }));
  const app = connect([{ successful: true, data: { messages } }], { approved: true });
  const { block, notes } = await app.call();
  for (const { subject } of messages) expect(block).toContain(subject);
  expect(notes).toContain("FES AI shortened this answer to fit");
  const where = [{ field: "id", is: "equals" as const, value: "m3" }];
  const first = await app.read({ work: "text", field: "body", where });
  const second = await app.read({ work: "text", field: "body", where, start: LIMIT });
  expect(first.block + second.block).toBe(body(3));
  expect(app.calls).toHaveLength(1);
});

test("an answer over the 4 MB limit is refused, and nothing of it can be counted", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "a".repeat(MAX_MCP_BODY_BYTES) }] } });
  const app = connect([{ body }]);
  const { block } = await app.call();
  expect(block).toContain("RESPONSE_TOO_LARGE");
  expect(await app.readRaw({ work: "count" })).toStartWith("No answer from an app is kept in this reply.");
});

test("an answer just under the limit is counted", async () => {
  const rows = Array.from({ length: 20_001 }, (_, index) => ({ id: index, amount: "0.10", pad: "x".repeat(150) }));
  const app = connect([rows]);
  expect(JSON.stringify(rows).length).toBeGreaterThan(3.5 * 1024 * 1024);
  await app.call();
  expect((await app.read({ work: "sum", field: "amount" })).data.totals).toEqual([{ sum: "2000.10", rows: 20_001 }]);
});
