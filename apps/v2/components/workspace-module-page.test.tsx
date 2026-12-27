// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ALL_MODULES } from "@/lib/module-preferences";
import type { AccessMe } from "@/lib/team-access";
import { moduleQueryWorkspace, workspaceModuleState, WorkspaceModulesContext, type WorkspaceModules } from "@/lib/workspace-modules";
import { OrdersView } from "./orders/orders-view";
import { RequestsView } from "./requests/requests-view";
import { ReviewPurchase } from "./thread/purchase-request-review";
import { StoreComparison } from "./thread/store-search-results";
import { WorkspaceModulePage } from "./workspace-module-page";

const grant = { userId: "user-a", workspaceId: "team-a", role: "member" as const, ...ALL_MODULES, orders: false };

describe("the current member's grant", () => {
  test("only an authenticated member with a workspace starts the grant query", () => {
    const access: AccessMe = {
      signedIn: true, mode: "invite_only", pendingRequest: null,
      member: { workspaceId: "team-a", workspaceName: "Team A", email: "a@example.com", role: "member" },
    };
    expect(moduleQueryWorkspace("user-a", true, access)).toBe("team-a");
    expect(moduleQueryWorkspace(null, true, access)).toBeNull();
    expect(moduleQueryWorkspace("user-a", false, access)).toBeNull();
    expect(moduleQueryWorkspace("user-a", true, { ...access, platformAdmin: true, member: null })).toBeNull();
    expect(moduleQueryWorkspace("user-a", true, { ...access, signedIn: false })).toBeNull();
    expect(moduleQueryWorkspace("user-a", undefined, access)).toBeUndefined();
    expect(moduleQueryWorkspace(undefined, true, access)).toBeUndefined();
    expect(moduleQueryWorkspace("user-a", true, undefined)).toBeUndefined();
  });

  test("only this account's grant for this workspace can enable either module", () => {
    expect(workspaceModuleState("user-a", "team-a", grant)).toEqual({ ...grant, kind: "ready", orders: false, requests: true });
    expect(workspaceModuleState("user-b", "team-a", grant)).toEqual({ kind: "unavailable" });
    expect(workspaceModuleState("user-a", "team-b", grant)).toEqual({ kind: "unavailable" });
  });

  test("pending, unseated, failed and malformed results all fail closed", () => {
    const read = (value: unknown) => workspaceModuleState("user-a", "team-a", value).kind;
    expect(read(undefined)).toBe("loading");
    expect(read(null)).toBe("ineligible");
    expect(read(new Error("missing backend function"))).toBe("unavailable");
    expect(read({ ...grant, orders: "true" })).toBe("unavailable");
    expect(read({ ...grant, role: null })).toBe("unavailable");
    expect(read({ ...grant, orders: undefined })).toBe("unavailable");
  });

  test("a server from before Agents and Integrations had a switch takes nothing away", () => {
    const older = { ...grant, agents: undefined, integrations: undefined };
    expect(workspaceModuleState("user-a", "team-a", older)).toEqual({ ...grant, kind: "ready" });
  });
});

function render(path: string, value: WorkspaceModules, children: ReactNode) {
  return renderToStaticMarkup(
    <PathnameContext.Provider value={path}>
      <WorkspaceModulesContext.Provider value={value}>{children}</WorkspaceModulesContext.Provider>
    </PathnameContext.Provider>,
  );
}

// No Convex provider: the real protected panels would throw if either mount ran.
for (const [name, view] of [["orders", <OrdersView key="o" />], ["requests", <RequestsView key="r" />]] as const) {
  test(`${name} direct link explains a denial without mounting protected queries`, () => {
    const denied = { ...grant, kind: "ready" as const, orders: name !== "orders", requests: name !== "requests" };
    expect(render(`/${name}`, denied, view)).toContain("Ask your workspace admin");
    expect(render(`/${name}`, { kind: "unavailable" }, view)).toContain("Refresh to try again");
    expect(render(`/${name}`, { kind: "loading" }, view)).toContain("Checking your workspace access");
  });

  test(`a latched ${name} page runs no protected query on a chat route, even with a grant`, () => {
    expect(render("/thread/abc", { ...grant, kind: "ready", orders: true, requests: true }, view)).toBe("");
  });

  test(`${name} is reachable by direct link on a grant, without personal preferences`, () => {
    const allowed = { ...grant, kind: "ready" as const, orders: name === "orders", requests: name === "requests" };
    expect(render(`/${name}`, allowed, <WorkspaceModulePage module={name}>Granted page</WorkspaceModulePage>)).toBe("Granted page");
  });
}

test("a pending grant preserves a direct order link, but a settled denial activates its cleanup", () => {
  const page = <WorkspaceModulePage module="orders" blockedContent="Discard link">Order form</WorkspaceModulePage>;
  expect(render("/orders", { kind: "loading" }, page)).not.toContain("Discard link");
  expect(render("/orders", { ...grant, kind: "ready", orders: false, requests: true }, page)).toContain("Discard link");
  expect(render("/orders", { ...grant, kind: "ready", orders: true, requests: true }, page)).toBe("Order form");
});

test("product links and comparison remain when Orders is off; only the purchase action changes", () => {
  const listing = { store: "homedepot" as const, url: "https://www.homedepot.com/p/317191212", title: "Drill", priceCents: 2497 };
  const comparison = (orders: boolean) => render("/thread/abc", { ...grant, kind: "ready", orders, requests: false },
    <StoreComparison selected={[listing]} onRemove={() => {}} renderReview={(item) => (
      <ReviewPurchase url={item.url} title={item.title} qty={1}>Review request</ReviewPurchase>
    )} />,
  );
  const denied = comparison(false);
  expect(denied).toContain(`href="${listing.url}"`);
  expect(denied).toContain("$24.97");
  expect(denied).not.toContain("Review purchase request:");
  expect(comparison(true)).toContain('aria-label="Review purchase request: Drill"');
});
