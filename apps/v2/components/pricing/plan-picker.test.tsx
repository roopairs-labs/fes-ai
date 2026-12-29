// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/* The plan cards show at once. What a button does depends on the plan someone
   has, so theirs wait for the answer from billing. */

const MINA = { id: "user_mina" };
const FAILED = { message: "Something went wrong.", code: "internal_error" };

let person: { isLoaded: boolean; user: object | null };
let prices: { products: object[]; isLoading: boolean; error: object | null };
let customer: object | null;
let canManage: boolean;

const realClerk = await import("@clerk/nextjs");
const realBilling = await import("@/lib/billing");
mock.module("@clerk/nextjs", () => ({ ...realClerk, useUser: () => person }));
mock.module("@/lib/billing", () => ({
  ...realBilling,
  usePricingTable: () => ({ ...prices, refetch: () => {} }),
  useCustomer: () => ({
    customer,
    buyer: person.user ? "user_mina:fixture-company" : null,
    workspace: person.user ? { name: "Fixture company", canManage } : null,
  }),
}));
mock.module("@/components/auth/auth-modal", () => ({ AuthModal: () => null }));

const { PlanPicker } = await import("./plan-picker");

/** The words on each card's button, Free first, and whether it can be pressed. */
function buttons(state: { person?: typeof person; prices?: Partial<typeof prices>; customer?: object; canManage?: boolean }) {
  person = state.person ?? { isLoaded: true, user: MINA };
  prices = { products: [], isLoading: false, error: null, ...state.prices };
  customer = state.customer ?? null;
  canManage = state.canManage ?? true;
  const html = renderToStaticMarkup(<PlanPicker />);
  const cards = [...html.matchAll(/<article\b[\s\S]*?<\/article>/g)].map(([card]) => card).join("");
  return [...cards.matchAll(/<button([^>]*)>([^<]*)</g)].map(([, attributes, words]) =>
    / disabled=""/.test(attributes) ? `(${words})` : words,
  );
}

const onMini = {
  prices: {
    products: [
      { id: "free", scenario: "downgrade" },
      { id: "mini", scenario: "active" },
      { id: "turbo", scenario: "upgrade" },
      { id: "mega", scenario: "upgrade" },
    ],
  },
  customer: { products: [{ id: "mini", status: "active" }] },
};

test("until billing answers, no button is on and no plan is marked as theirs", () => {
  const waiting = ["(Start free)", "(Choose plan)", "(Choose plan)", "(Choose plan)"];
  expect(buttons({ prices: { isLoading: true } })).toEqual(waiting);
  expect(buttons({ person: { isLoaded: false, user: null } })).toEqual(waiting);
});

test("then theirs is marked, and the others say what they do", () => {
  expect(buttons(onMini)).toEqual(["Move to Free", "(Current plan)", "Upgrade", "Upgrade"]);
  expect(buttons({ customer: { products: [] } })).toEqual(["(Current plan)", "Choose plan", "Choose plan", "Choose plan"]);
});

test("a member sees the current plan but can't choose another", () => {
  expect(buttons({ ...onMini, canManage: false })).toEqual(["(Current plan)"]);
  expect(renderToStaticMarkup(<PlanPicker />)).toContain("Only workspace owners and admins can change the plan.");
});

test("someone signed out can press at once: it opens the sign-in", () => {
  const signedOut = { isLoaded: true, user: null };
  expect(buttons({ person: signedOut, prices: { isLoading: true } })).toEqual(["Start free", "Choose plan", "Choose plan", "Choose plan"]);
});

test("a failed answer leaves the buttons on, and says nothing about their plan", () => {
  const failed = { error: FAILED };
  const open = ["Start free", "Choose plan", "Choose plan", "Choose plan"];
  expect(buttons({ prices: failed })).toEqual(open);
  // Also while it is asked again.
  expect(buttons({ prices: { ...failed, isLoading: true } })).toEqual(open);
});

test("pricing explains a failed read and offers to retry it", () => {
  buttons({ prices: { error: FAILED } });
  const html = renderToStaticMarkup(<PlanPicker />);
  expect(html).toContain("Pricing is temporarily unavailable.");
  expect(html).toContain("Try again");
});
