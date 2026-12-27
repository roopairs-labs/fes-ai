// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { OpenInvite } from "@/lib/team-access";
import { InviteOffer } from "./invite-offer";

const acme: OpenInvite = {
  inviteId: "acme",
  workspaceName: "Acme Kitchens",
  inviterName: "Priya Shah",
  role: "member",
  expiresAt: 2,
};
const bay: OpenInvite = { ...acme, inviteId: "bay", workspaceName: "Bay Foods", inviterName: null, role: "admin" };
const depot: OpenInvite = { ...acme, inviteId: "depot", workspaceName: "Depot Grill", role: "owner" };

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const offer = (invites: OpenInvite[], joining: string | null = null, offline = false) =>
  renderToStaticMarkup(<InviteOffer invites={invites} joining={joining} offline={offline} onJoin={() => {}} />);
/** Each button's name for a screen reader, and whether it can be pressed. */
const buttons = (markup: string) =>
  [...markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attributes, content]) => ({
    name: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? text(content),
    off: attributes.includes('aria-disabled="true"'),
  }));

describe("invite offer", () => {
  test("one invite names the workspace, who asked and the role, with one button", () => {
    const markup = offer([acme]);
    expect(text(markup)).toBe(
      "Join Acme Kitchens Priya Shah invited you to join as a member. Join Acme Kitchens",
    );
    expect(buttons(markup)).toEqual([{ name: "Join Acme Kitchens", off: false }]);
  });

  test("several invites get a row and a Join button each, and say only one can be taken", () => {
    const markup = offer([acme, bay, depot]);
    const out = text(markup);
    expect(out).toContain("You have 3 invites. You can be in one workspace at a time.");
    expect(out).toContain("Acme Kitchens Priya Shah invited you to join as a member.");
    expect(out).toContain("Bay Foods You're invited to join as an admin.");
    expect(out).toContain("Depot Grill Priya Shah invited you to join as an owner.");
    expect(buttons(markup).map(({ name }) => name)).toEqual(["Join Acme Kitchens", "Join Bay Foods", "Join Depot Grill"]);
  });

  test("while one is being joined, no button can be pressed and none loses the focus", () => {
    expect(buttons(offer([acme], "acme"))).toEqual([{ name: "Joining", off: true }]);
    const several = offer([acme, bay], "bay");
    expect(buttons(several)).toEqual([
      { name: "Join Acme Kitchens", off: true },
      { name: "Joining Bay Foods", off: true },
    ]);
    expect(several).not.toContain(' disabled=""');
  });

  test("a join that has to wait for the connection says so where a screen reader listens", () => {
    const said = (markup: string) => text(/<div role="status"[^>]*>(.*?)<\/div>/.exec(markup)![1]);
    expect(said(offer([acme], null, true))).toBe("");
    expect(said(offer([acme], "acme", true))).toBe("You're offline. You'll join as soon as you're back online.");
    expect(said(offer([acme, bay], "bay", true))).toBe("You're offline. You'll join as soon as you're back online.");
  });
});
