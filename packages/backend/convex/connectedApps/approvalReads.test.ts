import { describe, expect, test } from "vitest";

import { parseApprovalReads, readRecordValues, readRequest, writeRequest } from "./approvalReads";

const job = {
  readTool: "get_record",
  readAction: { path: ["request", "action"], value: "job.get" },
  readId: ["request", "id"],
  recordId: ["identity", "id"],
  writes: {
    update_record: {
      action: { path: ["request", "action"], value: "job.update" },
      id: ["request", "id"],
      changes: ["request", "changes"],
    },
  },
  fields: ["status", "note", "priority", "active"],
};

const fixture = () => parseApprovalReads([job])[0]!;
const readArgs = { request: { action: "job.get", id: 1042 } };
const writeArgs = { request: { action: "job.update", id: 1042, changes: { status: "Ready" } } };

describe("approval read rules", () => {
  test("reads exact selectors and keeps endpoints outside policy", () => {
    expect(parseApprovalReads([job])).toEqual([job]);
    expect(parseApprovalReads(undefined)).toEqual([]);
    expect(parseApprovalReads(job)).toEqual([]);
  });

  const invalidRules: Record<string, unknown>[] = [
    { readId: [] },
    { readId: [0] },
    { readId: ["request", " "] },
    { readId: ["request", " id"] },
    { readId: ["request", "constructor"] },
    { readId: ["request", "toString"] },
    { readId: ["request", "__proto__"] },
    { readId: ["request", "prototype"] },
    { readId: Array(12).fill("request") },
    { recordId: ["x".repeat(300)] },
    { readTool: "x".repeat(300) },
    { readAction: { path: ["action"], value: " " } },
    { readAction: { path: ["action"], value: "x".repeat(600) } },
    { fields: ["status", "status"] },
    { fields: ["__proto__"] },
    { fields: [] },
    { fields: Array.from({ length: 250 }, (_, i) => `field${i}`) },
    { writes: [] },
    { writes: {} },
    { writes: { constructor: job.writes.update_record } },
    { writes: { update_record: { ...job.writes.update_record, changes: ["request", 0] } } },
  ];
  test.each(invalidRules.map((invalid): [Record<string, unknown>] => [invalid]))(
    "rejects an invalid rule and does not recover its remaining rules: %j",
    (invalid) => {
      const valid = { ...job, readTool: "different_tool", writes: { update_cooler: job.writes.update_record } };
      expect(parseApprovalReads([{ ...job, ...invalid }])).toEqual([]);
      expect(parseApprovalReads([valid, { ...job, ...invalid }])).toEqual([]);
    },
  );

  test("rejects duplicate or overlapping reads and duplicate write names", () => {
    const otherWrite = { update_cooler: job.writes.update_record };
    expect(parseApprovalReads([job, { ...job, writes: otherWrite }])).toEqual([]);
    expect(parseApprovalReads([job, {
      ...job, readAction: { path: ["action"], value: "cooler.get" }, writes: otherWrite,
    }])).toEqual([]);
    expect(parseApprovalReads([job, {
      ...job, readAction: { ...job.readAction, value: "cooler.get" },
    }])).toEqual([]);
    expect(parseApprovalReads([job, {
      ...job, readAction: { ...job.readAction, value: "cooler.get" }, writes: otherWrite,
    }])).toHaveLength(2);
    expect(parseApprovalReads([{ ...job, readTool: "update_record" }])).toHaveLength(1);
    expect(parseApprovalReads([{
      ...job, readTool: "update_record", readAction: job.writes.update_record.action,
    }])).toEqual([]);
  });
});

describe("exact request matching", () => {
  test("does not trim, normalize, or coerce the selector, tool name, or ID", () => {
    const rule = fixture();
    expect(readRequest(rule, "get_record", readArgs)).toBe(1042);
    expect(readRequest(rule, "get_record", { request: { ...readArgs.request, id: "1042" } })).toBe("1042");
    expect(readRequest(rule, "get_record", { request: { ...readArgs.request, id: " 1042 " } })).toBe(" 1042 ");
    expect(readRequest(rule, "GET_RECORD", readArgs)).toBeUndefined();
    expect(readRequest(rule, "get_record", { request: { ...readArgs.request, action: "job.get " } })).toBeUndefined();
    for (const id of [undefined, null, true, {}, [], " ", "x".repeat(201), -0, 1.25, 2 ** 53, Infinity]) {
      expect(readRequest(rule, "get_record", { request: { ...readArgs.request, id } })).toBeUndefined();
    }
  });

  test("walks only own data properties of plain objects, never array indexes or accessors", () => {
    const rule = fixture();
    const getter = () => { throw new Error("Must not invoke getters"); };
    expect(readRequest(rule, "get_record", Object.create(readArgs))).toBeUndefined();
    expect(readRequest(rule, "get_record", { request: Object.assign([], readArgs.request) })).toBeUndefined();
    expect(readRequest(rule, "get_record", { request: Object.setPrototypeOf(Object.assign([], readArgs.request), null) })).toBeUndefined();
    expect(readRequest(rule, "get_record", Object.defineProperty({}, "request", { get: getter }))).toBeUndefined();
    expect(readRequest(rule, "get_record", { request: Object.assign(Object.create(null), readArgs.request) })).toBe(1042);
  });

  test("returns the exact changes path and only supported top-level scalar changes", () => {
    const rule = fixture();
    const changes = { status: "Ready", note: null, active: false, nested: { name: "wrong" }, rows: [1] };
    expect(writeRequest(rule, "update_record", { request: { ...writeArgs.request, changes } })).toEqual({
      id: 1042,
      changesPath: ["request", "changes"],
      changes: { status: "Ready", note: null, active: false },
    });
    expect(writeRequest(rule, "toString", writeArgs)).toBeUndefined();
    expect(writeRequest(rule, "update_record", { request: { ...writeArgs.request, action: "job.get" } })).toBeUndefined();
    expect(writeRequest(rule, "update_record", { request: { ...writeArgs.request, changes: [{ status: "Ready" }] } })).toBeUndefined();
  });

  test("a long proposed value can still be compared to a complete short read value", () => {
    const note = "x".repeat(4_000);
    const write = { request: { ...writeArgs.request, changes: { note, unconfigured: "ignore" } } };
    expect(writeRequest(fixture(), "update_record", write)?.changes).toEqual({ note });
  });
});

describe("old values from one exact record", () => {
  test("matches typed record identity and returns only configured own scalars, preserving null", () => {
    const rule = fixture();
    const record = { identity: { id: 1042 }, status: "Working", note: null, priority: 1.5, active: false, unrelated: "omit" };
    expect(readRecordValues(rule, 1042, record)).toEqual({ status: "Working", note: null, priority: 1.5, active: false });
    expect(readRecordValues(rule, "1042", record)).toBeUndefined();
    expect(readRecordValues(rule, 1043, record)).toBeUndefined();
    expect(readRecordValues(rule, 1042, [record])).toBeUndefined();
    expect(readRecordValues(rule, 1042, { records: [record] })).toBeUndefined();
    expect(readRecordValues(rule, 1042, { ...record, identity: Object.create(record.identity) })).toBeUndefined();
  });

  test("drops shortened, oversized, nested, inherited and non-JSON values", () => {
    const rule = fixture();
    const identity = { id: "job-1042" };
    const getter = () => { throw new Error("Must not invoke getters"); };
    expect(readRecordValues(rule, identity.id, {
      identity, status: "Draft… (1234 chars)", note: "Early note… (2048 characters in all)", priority: Infinity, active: null,
    })).toEqual({ active: null });
    const unsupported = { identity, status: "x".repeat(9000), note: ["not a scalar"], priority: { number: 1 } };
    Object.defineProperty(unsupported, "active", { get: getter });
    expect(readRecordValues(rule, identity.id, unsupported)).toBeUndefined();
    expect(readRecordValues(rule, identity.id, Object.assign(Object.create({ active: true }), { identity }))).toBeUndefined();
  });

  test("bounds the combined captured values without truncating them", () => {
    const fields = Array.from({ length: 24 }, (_, i) => `field${i}`);
    const rule = parseApprovalReads([{ ...job, fields }])[0]!;
    const value = "x".repeat(3_000);
    const record = { identity: { id: 1042 }, ...Object.fromEntries(fields.map((field) => [field, value])) };
    const captured = readRecordValues(rule, 1042, record)!;
    expect(Object.keys(captured).length).toBeGreaterThan(0);
    expect(Object.keys(captured).length).toBeLessThan(fields.length);
    expect(Object.values(captured).every((current) => current === value)).toBe(true);
  });
});
