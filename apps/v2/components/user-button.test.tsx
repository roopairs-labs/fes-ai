// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, mock, test } from "bun:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

/* The account row must never wait on billing: whoever is signed in gets their
   name and menu, and a plan label only once the plan is known. */

type Billing = { buyer: string | null; customer: object | null; isLoading: boolean; error: Error | null };

const OLIVIA = { id: "user_olivia", fullName: "Olivia Owner", imageUrl: "" };
let billing: Billing;
let billingOn: boolean;

const realConvexReact = await import("convex/react");
const realClerk = await import("@clerk/nextjs");
const realBilling = await import("@/lib/billing");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useQueries: () => ({ features: { billing: billingOn, search: true, memory: true } }),
}));
mock.module("@clerk/nextjs", () => ({
  ...realClerk,
  useClerk: () => ({ signOut: async () => {} }),
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: OLIVIA }),
}));
mock.module("@/lib/billing", () => ({ ...realBilling, useCustomer: () => billing }));
mock.module("@/components/auth/auth-modal", () => ({ AuthModal: () => null }));

const { UserButton } = await import("./user-button");

function row(on: boolean, state: Partial<Billing>) {
  billingOn = on;
  billing = { buyer: on ? `${OLIVIA.id}:example-workspace` : null, customer: null, isLoading: false, error: null, ...state };
  const html = renderToStaticMarkup(
    <AppRouterContext.Provider value={{} as AppRouterInstance}>
      <PathnameContext.Provider value="/">
        <UserButton />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
  return {
    revealed: html.includes("is-revealed"),
    opensMenu: html.includes('aria-haspopup="menu"'),
    text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
  };
}

const nameAlone = { revealed: true, opensMenu: true, text: "O Olivia Owner" };

test("billing off: the name and menu, no plan", () => {
  expect(row(false, { error: new Error("Billing is off, skipping Autumn call") })).toEqual(nameAlone);
  // Not even one that is known.
  expect(row(false, { customer: { products: [] } })).toEqual(nameAlone);
});

test("billing slow or failing: the name and menu, no guess at the plan", () => {
  expect(row(true, { isLoading: true })).toEqual(nameAlone);
  expect(row(true, { error: new Error("Autumn is down") })).toEqual(nameAlone);
});

test("billing on: the plan joins the name once it is known", () => {
  expect(row(true, { customer: { products: [] } })).toEqual({ ...nameAlone, text: "O Olivia Owner Free" });
});
