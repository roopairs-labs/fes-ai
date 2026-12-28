// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, jest, test } from "bun:test";
import { act } from "react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { renderToStaticMarkup } from "react-dom/server";

import type { InvitePreview, InviteState, TeamMemberRow } from "@/lib/team-access";
import type { AccessRequestRow, WorkspaceOption } from "@/lib/team-api";
import { MOVE_AFTER_MS } from "@/lib/use-place-in-list";
import { InviteCard } from "./invite-card";
import { InviteForm, InviteLinkResult } from "./invite-form";
import { MembersList } from "./members-list";
import { mountInTest } from "./mount-in-test";
import { AccessRequestCard, AccessRequestsPanel } from "./team-parts";

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const noop = () => {};

const preview: InvitePreview = {
  workspaceName: "Acme Kitchens",
  inviterName: "Olive Owner",
  email: "jordan@acme.com",
  role: "admin",
  status: "valid",
  viewer: "invited",
};
const card = (state: InviteState, p: InvitePreview | null = preview) =>
  renderToStaticMarkup(
    <InviteCard state={state} preview={p} onAccept={noop} onSignIn={noop} onSignOut={noop} onContinue={noop}>
      The sign-up form
    </InviteCard>,
  );

describe("invite page states", () => {
  test("ready shows workspace, who invited them, role and an Accept button", () => {
    const out = text(card("ready"));
    expect(out).toContain("Join Acme Kitchens");
    expect(out).toContain("Olive Owner invited you to join as an admin.");
    expect(out).toContain("Accept invite");
    expect(out).not.toContain("The sign-up form");
  });

  test("signed out shows the form before accepting", () => {
    const out = text(card("sign_in"));
    expect(out).toContain("The sign-up form");
    expect(out).not.toContain("Accept invite");
  });

  for (const [state, line] of [
    ["expired", "This invite expired"],
    ["used", "This invite was already used"],
    ["revoked", "This invite was cancelled"],
    ["replaced", "There's a newer invite"],
    ["unconfirmed", "Still confirming your email"],
    ["wrong_email", "Wrong account"],
    ["unavailable", "Couldn't load this invite"],
  ] as const) {
    test(`${state} explains itself and offers no Accept`, () => {
      const out = text(card(state));
      expect(out).toContain(line);
      expect(out).not.toContain("Accept invite");
      expect(out).not.toContain("\u2014");
    });
  }

  test("a bad token says not found without a workspace name", () => {
    const out = text(card("missing", null));
    expect(out).toContain("Invite not found");
    expect(out).not.toContain("Join");
  });
});

describe("team members", () => {
  const members: TeamMemberRow[] = [
    { membershipId: "m1", userId: "o", email: "owner@acme.com", name: "Olive Owner", role: "owner" },
    { membershipId: "m2", userId: "a", email: "admin@acme.com", name: "Adam Admin", role: "admin" },
    { membershipId: "m3", userId: "m", email: "mem@acme.com", name: null, role: "member" },
  ];
  const list = (actor: { userId: string; role: "owner" | "admin" | "member" }) =>
    renderToStaticMarkup(<MembersList members={members} actor={actor} onSetRole={noop} onRemove={noop} />);

  test("a member sees names, emails and roles but no controls", () => {
    const markup = list({ userId: "m", role: "member" });
    expect(markup).not.toContain("<button");
    expect(text(markup)).not.toContain("Remove");
    expect(text(markup)).toContain("owner@acme.com");
    expect(text(markup)).toContain("mem"); // name falls back to the email's name part
  });

  test("an admin can change members but sees owners locked, with the rule", () => {
    const markup = list({ userId: "a", role: "admin" });
    expect(markup).toContain('aria-label="Role for mem@acme.com: Member"');
    expect(markup).not.toContain("Role for owner@acme.com");
    expect(markup).not.toContain("Role for admin@acme.com"); // themself
    expect(text(markup)).toContain("Only an owner can change an owner.");
    expect(text(markup)).toContain("This is you.");
  });

  test("an owner can change and remove everyone else", () => {
    const markup = list({ userId: "o", role: "owner" });
    expect(markup).toContain('aria-label="Role for admin@acme.com: Admin"');
    expect(text(markup).match(/Remove/g)?.length).toBe(2);
  });
});

describe("invites and access requests", () => {
  const form = (emailOn: boolean) =>
    renderToStaticMarkup(
      <InviteForm
        emailOn={emailOn}
        onCreate={async () => ({ inviteId: "i1" as Id<"invites">, inviteUrl: "x" })}
        onResend={async () => {}}
        getLink={async () => "x"}
      />,
    );

  test("the invite form says no email is sent until email is set up, and starts at member", () => {
    expect(text(form(false))).toContain("No email is sent");
    expect(text(form(false))).toContain("Create invite link");
    expect(text(form(true))).toContain("They get an email");
    expect(text(form(true))).toContain("Send invite");
    expect(form(true)).toContain('aria-label="Role: Member"');
  });

  test("an invite link is shown read-only with a copy button", () => {
    const markup = renderToStaticMarkup(<InviteLinkResult url="https://fes.ai/invite/tok" />);
    expect(markup).toContain('value="https://fes.ai/invite/tok"');
    expect(markup).toMatch(/readonly/i);
    expect(text(markup)).toContain("Copy link");
  });

  test("requests that haven't loaded don't read as none", () => {
    const panel = (requests: [] | undefined) =>
      text(renderToStaticMarkup(<AccessRequestsPanel requests={requests} workspaces={[]} onDecide={noop} />));
    expect(panel(undefined)).toContain("Loading requests");
    expect(panel([])).toContain("No requests waiting.");
  });

  test("each request is named for the person, and deciding on one leaves you on the next", async () => {
    const from = (name: string) =>
      ({ requestId: name, name, email: `${name.toLowerCase()}@bayco.com`, company: null, role: null, note: null }) as AccessRequestRow & { requestId: string };
    const panel = (...names: string[]) => <AccessRequestsPanel requests={names.map(from)} workspaces={[]} onDecide={noop} />;
    expect(renderToStaticMarkup(panel("Nia"))).toMatch(
      /role="group" aria-labelledby="([^"]+)" tabindex="-1"[^>]*><div id="\1"[^>]*><bdi>Nia<\/bdi> <bdi[^>]*>nia@bayco\.com<\/bdi><\/div>/,
    );

    expect(renderToStaticMarkup(panel())).toMatch(/tabindex="-1"[^>]*><p>No requests waiting\./);

    jest.useFakeTimers();
    const page = await mountInTest(panel("Nia", "Omar"));
    const decide = async (next: ReturnType<typeof panel>) => {
      await page.focus("Deny");
      await page.render(next);
      await act(async () => jest.advanceTimersByTime(MOVE_AFTER_MS));
    };
    await decide(panel("Omar"));
    expect(page.focused()).toStartWith("Omar omar@bayco.com");
    await decide(panel());
    expect(page.focused()).toBe("No requests waiting.");
    await page.unmount();
    jest.useRealTimers();
  });

  test("an access request offers new company (prefilled), existing workspace and deny", () => {
    const markup = renderToStaticMarkup(
      <AccessRequestCard
        request={{
          requestId: "r1" as never,
          email: "new@bayco.com",
          name: "Nia",
          company: "Bay Co",
          role: null,
          note: null,
          status: "pending",
          decidedAt: null,
          createdAt: 1,
          leftEmpty: null,
        }}
        workspaces={[
          {
            workspaceId: "w1" as never,
            name: "Acme Kitchens",
            kind: "company",
            hasOwner: true,
            ownerEmail: null,
            memberCount: 1,
            memberCountCapped: false,
            createdAt: 1,
          },
        ]}
        onDecide={noop}
      />,
    );
    const out = text(markup);
    expect(out).toContain("New company");
    expect(out).toContain("Existing workspace");
    expect(out).toContain("Approve as owner");
    expect(out).toContain("Deny");
    expect(markup).toContain('value="Bay Co"');
  });

  test("nobody can be added to our own workspace or a personal one", () => {
    const existing = (kinds: WorkspaceOption["kind"][]) =>
      /<input type="radio"[^>]*\/> *Existing workspace/.exec(
        renderToStaticMarkup(
          <AccessRequestCard
            request={{
              requestId: "r1" as never, email: "new@bayco.com", name: "Nia", company: null, role: null, note: null,
              status: "pending", decidedAt: null, createdAt: 1, leftEmpty: null,
            }}
            workspaces={kinds.map((kind) => ({
              workspaceId: kind as never, name: kind, kind, hasOwner: true, ownerEmail: null, memberCount: 1, memberCountCapped: false, createdAt: 1,
            }))}
            onDecide={noop}
          />,
        ),
      )![0];
    expect(existing(["platform", "personal"])).toContain("disabled");
    expect(existing(["platform", "personal", "company"])).not.toContain("disabled");
    expect(existing(["brand"])).not.toContain("disabled");
  });
});
