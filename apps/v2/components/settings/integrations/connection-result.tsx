import type { TestConnectionResult } from "@/lib/mcp-servers";

import { FormBanner } from "./form-banner";

/** Tools named in the result. The count covers all of them. */
const SHOWN_TOOLS = 6;

/** How a connection test went, or why a save didn't go through. */
export function ConnectionResult({ result }: { result: TestConnectionResult }) {
  const { ok, toolCount, tools, error } = result;
  if (!ok) {
    return <FormBanner tone="bad">{error ?? "Couldn't connect."}</FormBanner>;
  }
  if (toolCount === 0) {
    return (
      <FormBanner tone="warning">
        Connected, but this server has no tools yet, so chats can&apos;t use it.
      </FormBanner>
    );
  }
  const names = tools.slice(0, SHOWN_TOOLS).map((tool) => tool.name);
  return (
    <FormBanner tone="good">
      Connected · {toolCount} {toolCount === 1 ? "tool" : "tools"}
      {names.length > 0 && (
        <span className="opacity-70">
          {" "}
          ({names.join(", ")}
          {tools.length > SHOWN_TOOLS ? ", …" : ""})
        </span>
      )}
    </FormBanner>
  );
}
