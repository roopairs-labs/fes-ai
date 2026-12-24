import { describe, expect, test } from "bun:test";
import type { Tool } from "ai";

import { ACCESS_ENDED_TOOL_RESULT, guardToolsWithAccess } from "../convex/inference/accessGuard";

/* Every tool in a turn re-checks access right before it runs. Once access
   is gone, no tool body runs (no connector action, no paid lookup) and the
   turn is told to stop. */

function fakeTool(calls: string[], name: string): Tool {
  return {
    description: name,
    inputSchema: { type: "object" } as never,
    execute: async (input: unknown) => {
      calls.push(name);
      return { ran: name, input };
    },
  } as Tool;
}

const callOptions = { toolCallId: "call_1", messages: [] } as never;

describe("guardToolsWithAccess", () => {
  test("a removed member: no tool body runs and the turn is ended once", async () => {
    const calls: string[] = [];
    let denied = 0;
    const tools = guardToolsWithAccess(
      { mcp_call_tool: fakeTool(calls, "mcp_call_tool"), getWeather: fakeTool(calls, "getWeather") },
      { check: async () => false, onDenied: () => void denied++ },
    );
    expect(await tools.mcp_call_tool!.execute!({ tool: "create_work_order" }, callOptions)).toBe(
      ACCESS_ENDED_TOOL_RESULT,
    );
    expect(await tools.getWeather!.execute!({}, callOptions)).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(calls).toEqual([]);
    expect(denied).toBe(1);
  });

  test("still allowed: the tool runs with its input", async () => {
    const calls: string[] = [];
    const tools = guardToolsWithAccess(
      { calculate: fakeTool(calls, "calculate") },
      { check: async () => true, onDenied: () => {} },
    );
    expect(await tools.calculate!.execute!({ expression: "1+1" }, callOptions)).toEqual({
      ran: "calculate",
      input: { expression: "1+1" },
    });
    expect(calls).toEqual(["calculate"]);
  });

  test("access lost between two calls stops the second", async () => {
    const calls: string[] = [];
    let allowed = true;
    let denied = 0;
    const tools = guardToolsWithAccess(
      { a: fakeTool(calls, "a"), b: fakeTool(calls, "b") },
      { check: async () => allowed, onDenied: () => void denied++ },
    );
    await tools.a!.execute!({}, callOptions);
    allowed = false;
    expect(await tools.b!.execute!({}, callOptions)).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(calls).toEqual(["a"]);
    expect(denied).toBe(1);
  });

  test("a delayed grant cannot start a tool after another check ends the turn", async () => {
    const calls: string[] = [];
    let denied = 0;
    let checks = 0;
    let grant!: (value: boolean) => void;
    const delayed = new Promise<boolean>((resolve) => { grant = resolve; });
    const tools = guardToolsWithAccess(
      { a: fakeTool(calls, "a"), b: fakeTool(calls, "b") },
      { check: async () => (++checks === 1 ? delayed : false), onDenied: () => void denied++ },
    );
    const pending = tools.a!.execute!({}, callOptions);
    expect(await tools.b!.execute!({}, callOptions)).toBe(ACCESS_ENDED_TOOL_RESULT);
    grant(true);
    expect(await pending).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(calls).toEqual([]);
    expect(denied).toBe(1);
  });

  test("a failed check counts as denied, never as allowed", async () => {
    const calls: string[] = [];
    let denied = 0;
    const tools = guardToolsWithAccess(
      { a: fakeTool(calls, "a") },
      {
        check: async () => {
          throw new Error("read timed out");
        },
        onDenied: () => void denied++,
      },
    );
    expect(await tools.a!.execute!({}, callOptions)).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(calls).toEqual([]);
    expect(denied).toBe(1);
  });

  test("tools without an execute are passed through untouched", () => {
    const clientSide = { description: "form", inputSchema: { type: "object" } } as unknown as Tool;
    const tools = guardToolsWithAccess(
      { ask: clientSide },
      { check: async () => false, onDenied: () => {} },
    );
    expect(tools.ask).toBe(clientSide);
  });
});
