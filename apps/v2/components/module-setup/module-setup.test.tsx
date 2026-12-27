// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { getComposerDraft, setComposerDraft } from "@/lib/composer-draft";
import {
  ALL_MODULES,
  chatFaceOffersSetup,
  MODULE_KEYS,
  modulePrefsState,
  NO_MODULES,
  saveLabel,
  SEATLESS_MODULES,
  shouldOfferSetup,
  visibleModules,
  type ModulePrefs,
  type ModulePrefsState,
} from "@/lib/module-preferences";
import { dismissalKey } from "@/lib/module-setup-dismissal";
import type { AccessMe } from "@/lib/team-access";
import { mobileSections } from "../mobile/tab-sections";
import { SidebarModulesCardView } from "../settings/sidebar-modules-card";
import { ModuleSetupOfferView } from "./module-setup-offer";

/* What chat-first setup promises a person: their navigation stays as it was
   until they choose, a choice of all, one or none shows exactly that on
   desktop and phone, Members never moves, and the home chat offers the choice
   quietly without ever standing in the composer's way. */

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const noop = () => {};

const member: AccessMe = {
  signedIn: true,
  mode: "invite_only",
  member: { workspaceId: "ws_1", workspaceName: "Acme", role: "member", email: "a@acme.com" },
  pendingRequest: null,
};
const configured = (prefs: ModulePrefs): ModulePrefsState => ({ kind: "configured", workspaceId: "ws_1", prefs });
const unconfigured: ModulePrefsState = { kind: "unconfigured", workspaceId: "ws_1" };
const loading: ModulePrefsState = { kind: "loading", workspaceId: "ws_1" };
const ONLY_REQUESTS: ModulePrefs = { ...NO_MODULES, requests: true };
const ONLY_ORDERS: ModulePrefs = { ...NO_MODULES, orders: true };

describe("who has module preferences", () => {
  test("only a signed-in member with a workspace", () => {
    expect(modulePrefsState(member, null).kind).toBe("unconfigured");
    expect(modulePrefsState(undefined, null).kind).toBe("ineligible");
    expect(modulePrefsState({ ...member, signedIn: false }, null).kind).toBe("ineligible");
    expect(modulePrefsState({ ...member, member: null }, null).kind).toBe("ineligible");
    expect(modulePrefsState({ ...member, member: { ...member.member!, workspaceId: null } }, null).kind).toBe("ineligible");
    expect(modulePrefsState({ ...member, member: null, platformAdmin: true }, null).kind).toBe("ineligible");
  });

  test("a platform admin can look like an owner before actually holding a seat", () => {
    const admin: AccessMe = {
      ...member, platformAdmin: true,
      member: { ...member.member!, role: "owner" },
    };
    const state = modulePrefsState(admin, "no_seat");
    expect(state.kind).toBe("ineligible");
    expect(visibleModules(true, state)).toEqual(ALL_MODULES);
    expect(modulePrefsState(admin, null)).toEqual(unconfigured);
  });

  test("still loading, failed or malformed reads as loading, never as a choice", () => {
    expect(modulePrefsState(member, undefined).kind).toBe("loading");
    expect(modulePrefsState(member, { orders: "yes", requests: true }).kind).toBe("loading");
    expect(modulePrefsState(member, ONLY_REQUESTS)).toEqual(configured(ONLY_REQUESTS));
  });

  test("a choice from a server without the Agents and Integrations switches still counts", () => {
    expect(modulePrefsState(member, { orders: false, requests: true })).toEqual(configured({ ...ALL_MODULES, orders: false }));
  });
});

describe("navigation before and after a choice", () => {
  test("a member who never chose keeps every module while loading and after", () => {
    expect(visibleModules(true, loading)).toEqual(ALL_MODULES);
    expect(visibleModules(true, unconfigured)).toEqual(ALL_MODULES);
    /* The platform admin visiting without a seat keeps today's rows too. */
    expect(visibleModules(true, { kind: "ineligible" })).toEqual(ALL_MODULES);
  });

  test("a personal preference can hide a tool, never restore a denied one", () => {
    for (const state of [unconfigured, loading, configured(ALL_MODULES)]) {
      expect(visibleModules(true, state, ONLY_REQUESTS)).toEqual(ONLY_REQUESTS);
      expect(visibleModules(true, state, NO_MODULES)).toEqual(NO_MODULES);
    }
    expect(visibleModules(true, configured(NO_MODULES), ALL_MODULES)).toEqual(NO_MODULES);
    expect(visibleModules(true, configured(ONLY_REQUESTS), ONLY_ORDERS)).toEqual(NO_MODULES);
  });

  test("off the team only Integrations and Agents appear, whatever was saved", () => {
    expect(SEATLESS_MODULES).toEqual({ ...NO_MODULES, integrations: true, agents: true });
    for (const saved of [ALL_MODULES, NO_MODULES]) {
      expect(visibleModules(false, configured(saved))).toEqual(SEATLESS_MODULES);
    }
  });

  test("all, one or none shows exactly that", () => {
    expect(visibleModules(true, configured(ALL_MODULES))).toEqual(ALL_MODULES);
    expect(visibleModules(true, configured(ONLY_REQUESTS))).toEqual(ONLY_REQUESTS);
    expect(visibleModules(true, configured(NO_MODULES))).toEqual(NO_MODULES);
  });
});

describe("phone tab bar", () => {
  const nav = (prefs: ModulePrefs, members = true) => ({ ...prefs, members });

  test("a member who never chose gets every section a computer shows", () => {
    const { tabs, more } = mobileSections(nav(visibleModules(true, unconfigured)), false);
    expect(tabs).toEqual(["chat", "history", "orders", "integrations", "more"]);
    expect(more).toEqual(["agents", "requests", "members", "settings"]);
  });

  test("chat only drops every module and keeps the rest", () => {
    const { tabs, more } = mobileSections(nav(NO_MODULES), false);
    expect(tabs).toEqual(["chat", "history", "more"]);
    expect(more).toEqual(["members", "settings"]);
  });

  test("every module has a place, as a tab or under More", () => {
    const { tabs, more } = mobileSections(nav(ALL_MODULES), false);
    for (const module of MODULE_KEYS) expect([...tabs, ...more]).toContain(module);
  });

  test("one module shows only that one", () => {
    const { tabs, more } = mobileSections(nav(ONLY_REQUESTS), false);
    expect(tabs).toEqual(["chat", "history", "more"]);
    expect(more).toEqual(["requests", "members", "settings"]);
  });

  test("off the team: Integrations has its tab, Agents and Settings are under More; incognito still hides history", () => {
    const { tabs, more } = mobileSections(nav(visibleModules(false, { kind: "ineligible" }), false), true);
    expect(tabs).toEqual(["chat", "integrations", "more"]);
    expect(more).toEqual(["agents", "settings"]);
  });
});

describe("when the home chat offers setup", () => {
  const base = { state: unconfigured, dismissed: false, draft: "", expanded: false };

  test("only to a member who never chose and didn't wave it off", () => {
    expect(shouldOfferSetup(base)).toBe(true);
    expect(shouldOfferSetup({ ...base, dismissed: true })).toBe(false);
    expect(shouldOfferSetup({ ...base, state: loading })).toBe(false);
    expect(shouldOfferSetup({ ...base, state: { kind: "ineligible" } })).toBe(false);
    expect(shouldOfferSetup({ ...base, state: configured(NO_MODULES) })).toBe(false);
  });

  test("steps aside for a typed or prefilled draft unless already opened", () => {
    expect(shouldOfferSetup({ ...base, draft: "need a walk-in tech" })).toBe(false);
    expect(shouldOfferSetup({ ...base, draft: "   " })).toBe(true);
    expect(shouldOfferSetup({ ...base, draft: "need a walk-in tech", expanded: true })).toBe(true);
  });
});

describe("where the chat face may hold the setup", () => {
  test("only a fresh signed-in home chat", () => {
    expect(chatFaceOffersSetup({ inThread: false, incognito: false, signedIn: true })).toBe(true);
    /* An open thread, new or existing, is the chat itself. */
    expect(chatFaceOffersSetup({ inThread: true, incognito: false, signedIn: true })).toBe(false);
    expect(chatFaceOffersSetup({ inThread: false, incognito: true, signedIn: true })).toBe(false);
    expect(chatFaceOffersSetup({ inThread: true, incognito: true, signedIn: true })).toBe(false);
    expect(chatFaceOffersSetup({ inThread: false, incognito: false, signedIn: false })).toBe(false);
  });

  test("a prefill landing in the composer hides the chip", () => {
    const base = { state: unconfigured, dismissed: false, expanded: false };
    setComposerDraft("");
    expect(shouldOfferSetup({ ...base, draft: getComposerDraft() })).toBe(true);
    /* What chat-view does with a marketing or share-sheet prefill. */
    setComposerDraft("Find a Hobart dishwasher tech near 94566");
    expect(shouldOfferSetup({ ...base, draft: getComposerDraft() })).toBe(false);
    setComposerDraft("");
  });
});

describe("Not now is per person and workspace", () => {
  test("two teammates on one device get separate keys, with no email in them", () => {
    const sam = dismissalKey("user_sam", "ws_1");
    const lee = dismissalKey("user_lee", "ws_1");
    expect(sam).not.toBe(lee);
    expect(dismissalKey("user_sam", "ws_2")).not.toBe(sam);
    expect(sam).not.toContain("@");
  });

  test("an unknown user or workspace has no key, so nothing is offered", () => {
    expect(dismissalKey(null, "ws_1")).toBeNull();
    expect(dismissalKey("user_sam", null)).toBeNull();
  });
});

describe("home chat setup", () => {
  const offer = (props: Partial<Parameters<typeof ModuleSetupOfferView>[0]> = {}) =>
    renderToStaticMarkup(
      <ModuleSetupOfferView
        expanded
        choice={NO_MODULES}
        pending={false}
        error={null}
        onExpand={noop}
        onToggle={noop}
        onSave={noop}
        onDismiss={noop}
        {...props}
      />,
    );

  test("starts as one quiet chip with a way to hide it", () => {
    const out = offer({ expanded: false });
    expect(text(out)).toContain("Set up your menu");
    expect(out).toContain('aria-label="Hide menu setup"');
    expect(text(out)).not.toContain("Orders");
  });

  test("opened, it starts chat only and offers every module as a toggle", () => {
    const out = offer();
    expect(text(out)).toContain("What do you want in your menu?");
    expect(text(out)).toContain("Integrations");
    expect(text(out)).toContain("Agents");
    expect(text(out)).toContain("Orders");
    expect(text(out)).toContain("Service requests");
    expect(out.match(/aria-pressed="false"/g)?.length).toBe(MODULE_KEYS.length);
    expect(text(out)).toContain("Keep it chat only");
    expect(text(out)).toContain("Not now");
    expect(text(out)).toContain("Change it anytime in Settings.");
  });

  test("the setup only offers tools the workspace permits", () => {
    const out = offer({ allowed: ONLY_REQUESTS, choice: ONLY_REQUESTS });
    expect(text(out)).not.toContain("Orders");
    expect(text(out)).toContain("Show Service requests");
    expect(out.match(/aria-pressed=/g)?.length).toBe(1);
  });

  test("the save button names up to two modules, counts more, and says when it's chat only", () => {
    expect(text(offer({ choice: ALL_MODULES }))).toContain("Show these 4");
    expect(offer({ choice: ALL_MODULES }).match(/aria-pressed="true"/g)?.length).toBe(MODULE_KEYS.length);
    expect(saveLabel({ ...ONLY_ORDERS, requests: true })).toBe("Show Orders and Service requests");
    expect(saveLabel(ONLY_ORDERS)).toBe("Show Orders");
    expect(saveLabel(ONLY_REQUESTS)).toBe("Show Service requests");
    expect(saveLabel(NO_MODULES)).toBe("Keep it chat only");
  });

  test("a failed save explains itself", () => {
    const out = offer({ error: "Couldn't save your menu. Check your connection and try again." });
    expect(out).toContain('role="alert"');
    expect(text(out)).toContain("Couldn't save your menu.");
  });

  test("copy promises nothing the app doesn't do", () => {
    const out = text(offer());
    expect(out).toContain("Nothing is bought automatically.");
    expect(out).toContain("This does not contact the Service Company.");
    expect(out).not.toMatch(/\brole\b|dispatch|\u2014/i);
  });
});

describe("Settings menu card", () => {
  const card = (value: ModulePrefs, isConfigured: boolean, busy = false) =>
    renderToStaticMarkup(
      <SidebarModulesCardView value={value} configured={isConfigured} busy={busy} error={null} onChange={noop} />,
    );

  test("before a choice, every switch is on and it says why", () => {
    const out = card(ALL_MODULES, false);
    expect(out.match(/aria-checked="true"/g)?.length).toBe(MODULE_KEYS.length);
    expect(text(out)).toContain("You haven't picked yet, so everything shows.");
  });

  test("restricted tools explain the limit and never show an editable switch", () => {
    const restricted = (allowed: ModulePrefs) => renderToStaticMarkup(
      <SidebarModulesCardView value={ALL_MODULES} configured allowed={allowed} busy={false} error={null} onChange={noop} />,
    );
    const one = restricted(ONLY_REQUESTS);
    expect(one).not.toContain('aria-label="Show Orders in the menu"');
    expect(one).toContain('aria-label="Show Service requests in the menu"');
    expect(text(one)).toContain("Ask your workspace admin for access.");
    expect(restricted(NO_MODULES)).not.toContain('role="switch"');
    expect(text(restricted(NO_MODULES))).not.toContain("Hidden tools still open");
  });

  test("the switches are disabled only while a save is pending", () => {
    const switches = (busy: boolean) => card(ONLY_REQUESTS, true, busy).match(/<button\b[^>]+>/g) ?? [];
    for (const busy of [false, true]) {
      const buttons = switches(busy);
      expect(buttons).toHaveLength(MODULE_KEYS.length);
      for (const button of buttons) expect(/\sdisabled(?:=|\s|>)/.test(button)).toBe(busy);
    }
  });

  test("chat only shows every switch off and keeps links working", () => {
    const out = card(NO_MODULES, true);
    expect(out.match(/aria-checked="false"/g)?.length).toBe(MODULE_KEYS.length);
    expect(out).toContain('aria-label="Show Orders in the menu"');
    expect(text(out)).toContain("Hidden tools still open from links.");
  });
});
