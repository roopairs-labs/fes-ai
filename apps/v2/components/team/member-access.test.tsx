// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ALL_MODULES, MODULE_KEYS } from "@/lib/module-preferences";
import type { AccessMe, TeamMemberRow } from "@/lib/team-access";
import { WorkspaceModulesContext, workspaceModuleState } from "@/lib/workspace-modules";
import { TeamAccessContext } from "@/lib/team-context";
import {
  beginSave,
  canEditMemberAccess,
  CHANGED_TEXT,
  endSave,
  isSaving,
  memberAccessView,
  saveMatches,
  shownAccess,
  type AccessTarget,
  type MemberAccessAnswer,
  type MemberAccessView,
  type ModuleSaves,
} from "./member-access-model";
import { MemberAccessPanel } from "./member-access-panel";
import { pendingSave, runSave, watchSave } from "./member-access-saves";
import { MembersList } from "./members-list";

/* What per-member Access promises: only a seated owner or admin sees it,
   only on another ordinary member; the dialog never shows a switch for an
   answer about someone else; each module saves on its own. */

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const noop = () => {};

const members: TeamMemberRow[] = [
  { membershipId: "m1", userId: "o", email: "owner@acme.com", name: "Olive Owner", role: "owner" },
  { membershipId: "m2", userId: "a", email: "admin@acme.com", name: "Adam Admin", role: "admin" },
  { membershipId: "m3", userId: "m", email: "mem@acme.com", name: null, role: "member" },
  { membershipId: "m4", userId: "n", email: "nia@acme.com", name: "Nia", role: "member" },
];
const [owner, admin, mem] = members;

const me = (role: "owner" | "admin" | "member", workspaceId: string | null = "ws_1"): AccessMe => ({
  signedIn: true,
  mode: "invite_only",
  member: { workspaceId, workspaceName: "Acme", role, email: "x@acme.com" },
  pendingRequest: null,
});

describe("who gets the Access button", () => {
  const can = (actor: { userId: string; role: "owner" | "admin" | "member" }, row: TeamMemberRow, workspaceId: string | null = "ws_1") =>
    canEditMemberAccess({ actor, row, workspaceId });

  test("seated owners and admins, on other ordinary members only", () => {
    expect(can({ userId: "o", role: "owner" }, mem)).toBe(true);
    expect(can({ userId: "a", role: "admin" }, mem)).toBe(true);
    expect(can({ userId: "o", role: "owner" }, admin)).toBe(false);
    expect(can({ userId: "a", role: "admin" }, owner)).toBe(false);
    expect(can({ userId: "m", role: "member" }, members[3])).toBe(false);
    expect(can({ userId: "m", role: "admin" }, mem)).toBe(false); // their own row
  });

  test("a platform admin who looks like an owner but holds no seat gets nothing", () => {
    expect(can({ userId: "", role: "owner" }, mem)).toBe(false);
    expect(can({ userId: "o", role: "owner" }, mem, null)).toBe(false);
  });

  test("the caller's own row need not be on the loaded roster page", () => {
    expect(can({ userId: "off-page", role: "admin" }, mem)).toBe(true);
  });
});

describe("the members table mount", () => {
  const table = (actor: { userId: string; role: "owner" | "admin" | "member" }, access: AccessMe | undefined, subject = actor.userId) =>
    renderToStaticMarkup(
      <TeamAccessContext.Provider value={access}>
        <WorkspaceModulesContext.Provider value={subject ? workspaceModuleState(subject, "ws_1", {
          workspaceId: "ws_1", userId: subject, role: actor.role, ...ALL_MODULES,
        }) : { kind: "ineligible" }}>
          <MembersList members={members} actor={actor} onSetRole={noop} onRemove={noop} />
        </WorkspaceModulesContext.Provider>
      </TeamAccessContext.Provider>,
    );

  test("the verified owner can edit a visible member even when no row is flagged isYou", () => {
    const markup = table({ userId: "", role: "owner" }, me("owner"), "off-page-owner");
    expect(markup).toContain('aria-label="Access for mem@acme.com"');
    expect(table({ userId: "", role: "owner" }, me("owner", "other"), "off-page-owner")).not.toContain("Access for");
  });

  test("an admin sees Access on ordinary members, closed and query free", () => {
    const markup = table({ userId: "a", role: "admin" }, me("admin"));
    expect(markup).toContain('aria-label="Access for mem@acme.com"');
    expect(markup).toContain('aria-label="Access for nia@acme.com"');
    expect(markup).not.toContain('aria-label="Access for owner@acme.com"');
    expect(markup).not.toContain('aria-label="Access for admin@acme.com"');
    expect(markup).toContain('aria-haspopup="dialog"');
    expect(text(markup)).not.toContain("Loading access");
  });

  test("members, unverified or seatless admins and admins without a workspace see none", () => {
    expect(table({ userId: "m", role: "member" }, me("member"))).not.toContain("Access for");
    expect(table({ userId: "", role: "owner" }, me("owner"))).not.toContain("Access for");
    expect(table({ userId: "o", role: "owner" }, me("owner", null))).not.toContain("Access for");
    expect(table({ userId: "o", role: "owner" }, undefined)).not.toContain("Access for");
  });
});

const target: AccessTarget = { workspaceId: "ws_1", actorUserId: "a", membershipId: "m3", userId: "m" };
const answer = (over: Partial<NonNullable<MemberAccessAnswer>["member"]> = {}, top: Partial<NonNullable<MemberAccessAnswer>> = {}) =>
  ({
    workspaceId: "ws_1",
    userId: "a",
    member: {
      membershipId: "m3",
      userId: "m",
      role: "member",
      ...ALL_MODULES,
      requests: false,
      configurable: true,
      updatedAt: null,
      ...over,
    },
    ...top,
  }) as unknown as MemberAccessAnswer;

describe("what the dialog draws", () => {
  test("a fresh answer about this person is ready", () => {
    expect(memberAccessView(answer(), target)).toEqual({ kind: "ready", access: { ...ALL_MODULES, requests: false } });
  });

  test("a server without the Agents switch leaves it on", () => {
    expect(memberAccessView(answer({ agents: undefined }), target)).toMatchObject({ access: { agents: true, requests: false } });
  });

  test("loading, failures and missing people never show switches", () => {
    expect(memberAccessView(undefined, target).kind).toBe("loading");
    expect(memberAccessView(new Error("boom"), target)).toEqual({ kind: "error", message: expect.any(String) });
    expect(memberAccessView(null as MemberAccessAnswer, target).kind).toBe("gone");
  });

  test("an answer about another workspace, actor, seat or person reads as changed", () => {
    expect(memberAccessView(answer({}, { workspaceId: "ws_2" } as never), target).kind).toBe("changed");
    expect(memberAccessView(answer({}, { userId: "o" } as never), target).kind).toBe("changed");
    expect(memberAccessView(answer({ membershipId: "m4" } as never), target).kind).toBe("changed");
    expect(memberAccessView(answer({ userId: "n" }), target).kind).toBe("changed");
  });

  test("a promoted member has nothing to set", () => {
    expect(memberAccessView(answer({ role: "admin", configurable: false }), target)).toEqual({ kind: "fixed", role: "admin" });
  });

  test("a save counts only for this person in this workspace", () => {
    const saved = { workspaceId: "ws_1", userId: "m", orders: true, requests: true } as never;
    expect(saveMatches(saved, target)).toBe(true);
    expect(saveMatches({ ...(saved as object), userId: "n" } as never, target)).toBe(false);
    expect(saveMatches({ ...(saved as object), workspaceId: "ws_2" } as never, target)).toBe(false);
  });
});

describe("independent saves", () => {
  test("each module saves on its own and keeps its own failure", () => {
    let saves: ModuleSaves = beginSave({}, "orders", false);
    expect(isSaving(saves, "orders")).toBe(true);
    expect(isSaving(saves, "requests")).toBe(false);
    saves = beginSave(saves, "requests", true);
    const saved = { ...ALL_MODULES, requests: false };
    expect(shownAccess(saved, saves)).toEqual({ ...ALL_MODULES, orders: false });
    saves = endSave(saves, "orders", "No permission.");
    expect(saves.orders).toEqual({ status: "failed", message: "No permission." });
    expect(isSaving(saves, "requests")).toBe(true);
    // A failed save shows the saved value again, not the one that failed.
    expect(shownAccess(saved, saves).orders).toBe(true);
    saves = endSave(saves, "requests");
    expect(saves.requests).toBeUndefined();
    saves = beginSave(saves, "orders", false); // retrying clears the old failure
    expect(saves.orders).toEqual({ status: "saving", enabled: false });
  });
});

describe("the dialog body", () => {
  const panel = (view: MemberAccessView, saves: ModuleSaves = {}) =>
    renderToStaticMarkup(<MemberAccessPanel name="Nia" view={view} saves={saves} onToggle={noop} />);
  const ready: MemberAccessView = { kind: "ready", access: { ...ALL_MODULES, requests: false } };

  test("a labelled switch for each module that says what it allows, and the permission note", () => {
    const markup = panel(ready);
    expect(markup).toContain('aria-label="Let Nia use Agents"');
    expect(markup).toContain('aria-label="Let Nia use Orders"');
    expect(markup).toContain('aria-label="Let Nia use Service requests"');
    expect(markup.match(/role="switch"/g)?.length).toBe(MODULE_KEYS.length);
    const out = text(markup);
    expect(out).toContain("Allowed");
    expect(out).toContain("Not allowed");
    expect(out).toContain("What shows in their own menu is still their choice");
    expect(out).toContain("Making them an admin allows all of these");
    expect(markup).not.toContain("\u2014");
  });

  test("a module mid-save is locked and says so; the other stays usable", () => {
    const markup = panel(ready, { requests: { status: "saving", enabled: true } });
    const rows = markup.split('data-module="');
    const orders = rows.find((row) => row.startsWith("orders"))!;
    const requests = rows.find((row) => row.startsWith("requests"))!;
    expect(requests).toContain('aria-busy="true"');
    expect(requests).toMatch(/role="switch"[^>]*disabled=""|disabled=""[^>]*role="switch"/);
    expect(text(requests)).toContain("Saving");
    expect(orders).not.toMatch(/disabled=""/);
  });

  test("a failed save explains itself next to its module", () => {
    const markup = panel(ready, { orders: { status: "failed", message: "You do not have permission to do that." } });
    expect(markup).toContain('role="alert"');
    expect(text(markup)).toContain("You do not have permission to do that.");
  });

  test("not-ready states explain themselves without switches", () => {
    for (const [view, line] of [
      [{ kind: "loading" }, "Loading access"],
      [{ kind: "gone" }, "Nia isn't on this team anymore."],
      [{ kind: "changed" }, CHANGED_TEXT],
      [{ kind: "fixed", role: "admin" }, "Nia is now an admin"],
      [{ kind: "error", message: "Couldn't load access." }, "Couldn't load access."],
    ] as [MemberAccessView, string][]) {
      const markup = panel(view);
      expect(markup).not.toContain('role="switch"');
      expect(text(markup)).toContain(line);
    }
  });
});

describe("saves that outlive the dialog", () => {
  const deferred = () => {
    let resolve!: (failure: string | undefined) => void;
    const promise = new Promise<string | undefined>((done) => (resolve = done));
    return { promise, resolve };
  };

  test("a second click on a saving module is refused, and the entry clears when it settles", async () => {
    const save = deferred();
    const first = runSave("k1:orders", false, () => save.promise, noop);
    expect(first?.enabled).toBe(false);
    expect(runSave("k1:orders", true, () => Promise.resolve(undefined), noop)).toBeUndefined();
    expect(runSave("k1:requests", true, () => Promise.resolve(undefined), noop)).toBeDefined();
    save.resolve(undefined);
    await first!.result;
    await Promise.resolve();
    expect(pendingSave("k1:orders")).toBeUndefined();
  });

  test("a failure while the dialog is open shows inline, not as a toast", async () => {
    const save = deferred();
    const toasts: string[] = [];
    const inline: (string | undefined)[] = [];
    const entry = runSave("k2:orders", true, () => save.promise, (failure) => toasts.push(failure))!;
    watchSave(entry, (failure) => inline.push(failure));
    save.resolve("No permission.");
    await new Promise((done) => setTimeout(done, 0));
    expect(inline).toEqual(["No permission."]);
    expect(toasts).toEqual([]);
  });

  test("after closing or switching accounts, the notice never includes a person, module or server details", async () => {
    const save = deferred();
    const toasts: string[] = [];
    const inline: (string | undefined)[] = [];
    const entry = runSave("k3:requests", false, () => save.promise, (failure) =>
      toasts.push(failure),
    )!;
    const stop = watchSave(entry, (failure) => inline.push(failure));
    stop(); // dialog closed
    save.resolve("Nia cannot use Requests in Acme.");
    await new Promise((done) => setTimeout(done, 0));
    expect(inline).toEqual([]);
    expect(toasts).toEqual(["An access change didn't save. Check Settings > Members before trying again."]);
  });

  test("a reopened dialog picks the save back up; success stays quiet", async () => {
    const save = deferred();
    const toasts: string[] = [];
    runSave("k4:orders", true, () => save.promise, (failure) => toasts.push(failure));
    const reopened = pendingSave("k4:orders")!;
    expect(reopened.enabled).toBe(true);
    save.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pendingSave("k4:orders")).toBeUndefined();
    // Watching after it settled (between render and effect) still hears it.
    const done: (string | undefined)[] = [];
    watchSave(reopened, (failure) => done.push(failure));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toEqual([undefined]);
    expect(toasts).toEqual([]);
  });

  test("a save that throws still settles with readable text", async () => {
    const toasts: string[] = [];
    const entry = runSave("k5:orders", true, () => Promise.reject(new Error("socket")), (failure) => toasts.push(failure));
    expect(await entry!.result).toContain("Couldn't save that");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toasts.length).toBe(1);
  });
});
