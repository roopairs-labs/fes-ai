// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { STARTER_AGENTS } from "@whirl/backend/convex/agentKit/starters";
import { ApprovalCardView } from "@/components/thread/approval-card";
import { ExactCall } from "@/components/thread/approval-details";
import type { MessagePhase } from "@/lib/messages";
import { completedLabel } from "@/lib/phase-activity";
import { AgentBadgeView } from "./agent-badge";
import { AgentCard } from "./agent-card";

/* What a person sees for agents: the starter cards, the header badge, and
   the approval card in each of its states. Text checks follow the copy
   rules: Service Companies, honest labels, no em dashes. */

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function noop() {}

describe("agent cards", () => {
  test("every starter renders its name, permission and capabilities", () => {
    for (const agent of STARTER_AGENTS) {
      const html = renderToStaticMarkup(
        <AgentCard agent={agent} searchOn onStart={noop} onCopy={noop} />,
      );
      const shown = text(html);
      expect(shown).toContain(agent.name);
      expect(shown).toContain("Read-only");
      expect(shown).toContain("Start a chat");
      expect(shown).toContain("Copy and edit");
      expect(shown).toContain("Manufacturer locators");
      expect(html).not.toContain("\u2014");
      expect(shown.toLowerCase()).not.toMatch(/\bshops?\b|\btools?\b/);
    }
  });

  test("Find Service says Service Companies and lists the directory", () => {
    const agent = STARTER_AGENTS.find((entry) => entry.name === "Find Service")!;
    const shown = text(
      renderToStaticMarkup(<AgentCard agent={agent} searchOn onStart={noop} />),
    );
    expect(shown).toContain("Service Companies");
    expect(shown).toContain("FES Directory");
    expect(shown).not.toContain("Copy and edit");
  });

  test("your own agent offers edit and delete", () => {
    const html = renderToStaticMarkup(
      <AgentCard
        agent={{
          ...STARTER_AGENTS[0],
          key: "abc",
          source: "user",
          name: "Night Crew",
          permissions: { mode: "ask_before_actions" },
          tools: { builtin: [], integrations: ["Work Orders"] },
        }}
        searchOn
        onStart={noop}
        onEdit={noop}
        onDelete={noop}
      />,
    );
    expect(html).toContain('aria-label="Edit Night Crew"');
    expect(html).toContain('aria-label="Delete Night Crew"');
    expect(text(html)).toContain("Can take actions, asks first");
    expect(text(html)).toContain("Work Orders");
  });
});

describe("read-only documents copy", () => {
  test("a read-only agent's documents capability reads as read only", () => {
    const html = renderToStaticMarkup(
      <AgentCard
        agent={{
          ...STARTER_AGENTS[0],
          key: "def",
          source: "user",
          name: "Reader",
          permissions: { mode: "read_only" },
          tools: { builtin: ["documents"], integrations: [] },
        }}
        searchOn
        onStart={noop}
      />,
    );
    expect(text(html)).toContain("Documents (read only)");
  });
});

describe("agent badge", () => {
  test("shows who the chat runs as", () => {
    const html = renderToStaticMarkup(
      <AgentBadgeView name="Parts Finder" mode="read_only" />,
    );
    expect(text(html)).toContain("Parts Finder");
    expect(html).toContain("Running as Parts Finder, Read-only");
  });
});

const exactCall = (phase: MessagePhase) =>
  text(renderToStaticMarkup(<ExactCall phase={phase} explainCodes />)).trim();

describe("approval card", () => {
  const phase: MessagePhase = {
    kind: "approval",
    approvalId: "a1",
    agentName: "Night Crew",
    server: "Work Orders",
    tool: "create_work_order",
    arguments: '{"site":"Main St","summary":"Fryer down"}',
  };

  test("an open request asks first and says nothing happened yet", () => {
    const shown = text(renderToStaticMarkup(<ApprovalCardView phase={phase} />));
    expect(shown).toContain("Night Crew wants to take an action");
    expect(shown).toContain("Use “Create work order” in Work Orders Site: Main St Summary: Fryer down");
    expect(shown).not.toContain("create_work_order");
    expect(exactCall(phase)).toStartWith("Runs create_work_order on Work Orders with:");
    expect(shown).toContain("Approve");
    expect(shown).toContain("Deny");
    expect(shown).toContain("Nothing happens until you approve.");
    expect(shown).toContain("Fryer down");
  });

  test("answered requests show the decision instead of buttons", () => {
    const approved = text(
      renderToStaticMarkup(<ApprovalCardView phase={{ ...phase, decision: "approved" }} />),
    );
    expect(approved).toContain("You approved this.");
    expect(approved).not.toContain("Deny");
    const denied = text(
      renderToStaticMarkup(<ApprovalCardView phase={{ ...phase, decision: "denied" }} />),
    );
    expect(denied).toContain("You denied this. Nothing was sent.");
  });

  test("the card shows what became of an approved call", () => {
    const render = (extra: Partial<MessagePhase>) =>
      text(renderToStaticMarkup(<ApprovalCardView phase={{ ...phase, ...extra }} />));
    expect(render({ decision: "approved", outcome: "executed" })).toContain(
      "You approved this. It ran.",
    );
    expect(render({ decision: "approved", outcome: "failed" })).toContain(
      "You approved this, but it failed.",
    );
    const cancelled = render({ outcome: "cancelled" });
    expect(cancelled).toContain("Cancelled. Nothing was sent.");
    expect(cancelled).not.toContain("Approve");
    const expired = render({ outcome: "expired" });
    expect(expired).toContain("Expired. Nothing was sent.");
    expect(expired).not.toContain("Deny");
    const unknown = render({ decision: "approved", outcome: "unknown" });
    expect(unknown).toContain(
      "The request was sent, but we couldn't confirm the result. Check the connected app before trying again.",
    );
    expect(unknown).not.toContain("Nothing was sent");
    expect(unknown).not.toContain("Approve");
    for (const shown of [cancelled, expired, unknown]) expect(shown).not.toContain("\u2014");
  });

  test("an unknown outcome never blames access ending, whatever caused it", () => {
    // The card can't know why no answer came back (timeout, provider 5xx,
    // a stop, or access ending), so no variant of it may claim a cause.
    for (const decision of [undefined, "approved"] as const) {
      for (const actions of [undefined, ["Send email with Gmail"]]) {
        const shown = text(
          renderToStaticMarkup(
            <ApprovalCardView phase={{ ...phase, decision, actions, outcome: "unknown" }} />,
          ),
        );
        expect(shown).toContain("we couldn't confirm the result");
        expect(shown.toLowerCase()).not.toContain("access ended");
        expect(shown.toLowerCase()).not.toContain("timed out");
      }
    }
  });

  test("a long tool name and an unbroken server label wrap instead of widening the card", () => {
    const tool = "SERVICE_WORK_ORDER_CREATE_AND_ATTACH_TECHNICIAN_NOTE_V2";
    const server = "ServiceCompanyWorkOrdersAndTechnicianDispatchIntegration";
    for (const actions of [undefined, [`Create and attach technician note with ${server}`]]) {
      const html = renderToStaticMarkup(
        <ApprovalCardView phase={{ ...phase, tool, server, actions }} />,
      );
      const classOf = (fragment: string) => {
        const at = html.indexOf(fragment);
        expect(at).toBeGreaterThan(-1);
        const open = html.lastIndexOf("<", at);
        return /class="([^"]*)"/.exec(html.slice(open, html.indexOf(">", open)))?.[1] ?? "";
      };
      // The card itself shrinks and wraps anywhere.
      const card = /^<div class="([^"]*)"/.exec(html)?.[1] ?? "";
      expect(card).toContain("min-w-0");
      expect(card).toContain("[overflow-wrap:anywhere]");
      // The Runs line, header text and each action line wrap too.
      const details = renderToStaticMarkup(<ExactCall phase={{ ...phase, tool, server }} explainCodes />);
      const runLine = details.slice(details.lastIndexOf("<p", details.indexOf(`>${tool}<`)));
      expect(runLine).toMatch(/^<p class="[^"]*min-w-0[^"]*\[overflow-wrap:anywhere\]/);
      expect(classOf("wants to")).toContain("[overflow-wrap:anywhere]");
      if (actions) expect(classOf(actions[0])).toContain("[overflow-wrap:anywhere]");
    }
  });

  test("approving while a reply is still writing says it runs after", () => {
    const shown = text(
      renderToStaticMarkup(<ApprovalCardView phase={phase} generating />),
    );
    expect(shown).toContain("Approve");
    expect(shown).toContain("Runs after the current reply finishes.");
  });

  test("the card shows the full arguments, however long", () => {
    const long = JSON.stringify({ note: `${"x".repeat(7_000)}END` });
    const shown = text(
      renderToStaticMarkup(<ApprovalCardView phase={{ ...phase, arguments: long }} />),
    );
    expect(shown).toContain("END");
  });
});

describe("plain-chat approval card", () => {
  const plain: MessagePhase = {
    kind: "approval",
    approvalId: "a2",
    agentName: "FES AI",
    server: "Gmail",
    tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
    arguments: '{"tools":[{"tool_slug":"GMAIL_SEND_EMAIL","arguments":{"to":"ops@acme.test"}}]}',
    actions: ["Fetch emails with Gmail", "Send email with Gmail"],
  };

  test("says what FES AI wants to do in plain words, with the exact call behind a button", () => {
    const shown = text(renderToStaticMarkup(<ApprovalCardView phase={plain} />));
    expect(shown).toContain("FES AI wants to:");
    expect(shown).toContain("Fetch emails with Gmail");
    expect(shown).toContain("Send email with Gmail");
    expect(shown).not.toContain("COMPOSIO_MULTI_EXECUTE_TOOL");
    expect(exactCall(plain)).toStartWith("Runs COMPOSIO_MULTI_EXECUTE_TOOL on Gmail with:");
    expect(shown).toContain("ops@acme.test");
    expect(shown).toContain("Approve");
    expect(shown).toContain("Deny");
    expect(shown).not.toContain("\u2014");
  });

  test("the button says how many actions it covers", () => {
    const button = (...actions: string[]) =>
      /<button[^>]*>(Approve[^<]*)</.exec(renderToStaticMarkup(<ApprovalCardView phase={{ ...plain, actions }} />))?.[1];
    expect(button("Send email with Gmail")).toBe("Approve");
    expect(button("Fetch emails with Gmail", "Send email with Gmail")).toBe("Approve both");
    expect(button("Fetch emails with Gmail", "Send email with Gmail", "Create draft with Gmail")).toBe("Approve all 3");
  });

  test("a card from an older server with no plain words keeps the old copy", () => {
    const old: MessagePhase = { ...plain, actions: undefined };
    const shown = text(renderToStaticMarkup(<ApprovalCardView phase={old} />));
    expect(shown).toContain("FES AI wants to take an action");
    expect(shown).not.toContain("wants to:");
  });
});

describe("held calls", () => {
  test("other gate refusals say their own reason, not that an agent is read-only", () => {
    expect(
      completedLabel({
        kind: "mcp",
        server: "Gmail",
        tool: "GMAIL_SEND_EMAIL",
        ok: false,
        error: "Blocked: no actions in incognito chats",
      }),
    ).toBe("Skipped GMAIL_SEND_EMAIL: no actions in incognito chats");
    expect(
      completedLabel({
        kind: "mcp",
        server: "Gmail",
        tool: "GMAIL_SEND_EMAIL",
        ok: false,
        error: "Blocked: arguments too long to approve",
      }),
    ).toBe("Skipped GMAIL_SEND_EMAIL: arguments too long to approve");
  });

  test("a call a read-only agent skipped never reads as a connection failure", () => {
    expect(
      completedLabel({
        kind: "mcp",
        server: "Work Orders",
        tool: "create_work_order",
        ok: false,
        error: "Blocked: this agent is read-only",
      }),
    ).toBe("Skipped create_work_order: this agent is read-only");
    expect(
      completedLabel({ kind: "mcp", server: "Work Orders", ok: false, error: "timeout" }),
    ).toBe("Couldn't reach Work Orders");
  });

  test("an app that answered with an error isn't called out of reach", () => {
    expect(
      completedLabel({ kind: "mcp", server: "Work Orders", ok: false, error: "Site not found.", answeredError: true }),
    ).toBe("Work Orders answered with an error");
  });
});
