import { describe, expect, test } from "bun:test";

import { FES_TOOLS } from "../../convex/fes/schemas";
import { contract, inline, recorded, recordedCalls, violations } from "./contract";

/* The contract file, the recorded exchanges and chat's own tool table have to
   describe the same server. Refreshing one without the others fails here. */

type ListedTool = {
  name: string;
  title: string;
  description: string;
  annotations: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
};

const listed = recorded("tools/list").response.result.tools as ListedTool[];

describe("the published /mcp/fes contract", () => {
  test("names the same tools as the recorded server and as chat", () => {
    const names = Object.keys(contract.tools).sort();
    expect(listed.map((tool) => tool.name).sort()).toEqual(names);
    expect(Object.keys(FES_TOOLS).sort()).toEqual(names);
  });

  test.each(listed.map((tool) => [tool.name, tool] as const))(
    "%s reads the same in the contract and in the recorded tools/list",
    (name, tool) => {
      const { title: _title, ...annotations } = tool.annotations;
      const { $schema: _input, ...inputSchema } = tool.inputSchema;
      const { $schema: _output, ...outputSchema } = tool.outputSchema;
      const { input, output, ...published } = contract.tools[name];
      expect({
        title: tool.title,
        description: tool.description,
        annotations,
        input: inputSchema,
        output: outputSchema,
      }).toEqual({ ...published, input: inline(input), output: inline(output) } as never);
    },
  );

  test("every tool is read-only, because chat runs them without asking", () => {
    for (const [name, { annotations }] of Object.entries(contract.tools)) {
      expect({ name, ...annotations }).toMatchObject({
        name,
        readOnlyHint: true,
        destructiveHint: false,
      });
    }
  });
});

describe("recorded calls", () => {
  test("cover a good answer from every tool", () => {
    const answered = recordedCalls.filter(({ result }) => !result.isError);
    expect(new Set(answered.map(({ tool }) => tool))).toEqual(
      new Set(Object.keys(contract.tools)),
    );
  });

  test.each(recordedCalls.map((call) => [call.file, call] as const))(
    "%s follows the contract",
    (_file, { tool, args, result }) => {
      expect(violations(contract.tools[tool].input, args)).toEqual([]);
      expect(result.content.every(({ type, text }) => type === "text" && text.length > 0)).toBe(true);
      if (result.isError) return;
      expect(violations(contract.tools[tool].output, result.structuredContent)).toEqual([]);
    },
  );
});
