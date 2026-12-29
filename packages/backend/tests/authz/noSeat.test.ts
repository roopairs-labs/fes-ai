import { describe, expect, test } from "bun:test";

import {
  GATED_IN_IMPLEMENTATION,
  PUBLIC_ALLOWLIST,
} from "../../convex/membership/publicAllowlist";
import { useAuthzEnv } from "./lib/backend";
import { Stage, summarize } from "./lib/probe";
import { publicFunctions } from "./lib/surface";

/* Invite-only mode, for the four kinds of caller with no active seat:
   signed out, waiting on an access request, holding an invite they haven't
   accepted, and removed. Every public function is called for real, with
   arguments aimed at a member's rows, so a new function is covered the day
   it lands. summarize() names anything a call showed, changed, scheduled or
   sent out, so a bare "denied ..." line means it did nothing else. */

const CALLERS = ["visitor", "pending", "invited", "removed"] as const;
type Caller = (typeof CALLERS)[number];

/** The seat gate's answer, or the platform admin check's (FORBIDDEN). */
const refusals = (caller: Caller): readonly string[] =>
  caller === "visitor"
    ? ["denied NOT_SIGNED_IN"]
    : ["denied NOT_A_MEMBER", "denied FORBIDDEN"];

const NO_CUSTOMER = "error No customer identifier found for Autumn.identify()";

/** What each function that may answer someone with no seat does for them. */
const OPEN: Readonly<Record<string, string | Readonly<Record<Caller, string>>>> = {
  // Billing calls run the gate inside Autumn's identify callback.
  "autumn:billingPortal": NO_CUSTOMER,
  "autumn:createCustomer": NO_CUSTOMER,
  // The price list. Autumn is asked without a customer.
  "autumn:listProducts": "ok (data) | egress 1",
  "deployment:current": "ok (data) | markers deployment.version",
  "features:get": "ok (data)",
  // The sweep's sign-in is another member's, so it answers "refused".
  "hostApps/sessions:begin": {
    visitor: "denied NOT_SIGNED_IN",
    pending: "ok (data)",
    invited: "ok (data)",
    removed: "ok (data)",
  },
  // No host app is registered, and it says no more than that.
  "hostApps/signIn:redeem": "ok (data)",
  "integrationStore:listStore": "ok (empty)",
  // Someone invited is told where and by whom, and someone removed where their seat was.
  "membership/access:me": {
    visitor: "ok (data)",
    pending: "ok (data)",
    invited: "ok (data) | markers people.admin,workspaces.acme",
    removed: "ok (data) | markers workspaces.acme",
  },
  // Asking for access writes the caller's own request.
  "membership/access:requestAccess": {
    visitor: "denied NOT_SIGNED_IN",
    pending: "ok (data) | changed accessRequests: changed",
    invited: "ok (data) | changed accessRequests: added",
    removed: "ok (data) | changed accessRequests: added",
  },
  // For someone our staff approved, whose invite no longer works.
  "membership/access:askAgain": {
    visitor: "denied NOT_SIGNED_IN",
    pending: "ok (empty)",
    invited: "error NOT_INVITED",
    removed: "error NOT_INVITED",
  },
  // The sweep's token is made up; invites with a real one are tested apart.
  "membership/invites:accept": {
    visitor: "denied NOT_SIGNED_IN",
    pending: "error INVITE_INVALID",
    invited: "error INVITE_INVALID",
    removed: "error INVITE_INVALID",
  },
  "membership/invites:preview": "ok (empty)",
  "skillStore:listStore": "ok (empty)",
};

const isOpen = (key: string) => key in PUBLIC_ALLOWLIST || key in GATED_IN_IMPLEMENTATION;

describe("callers with no seat (invite_only)", () => {
  useAuthzEnv("invite_only");

  for (const caller of CALLERS) {
    test(`${caller}: every function off the public allowlist refuses`, async () => {
      const gated = (await publicFunctions()).filter((entry) => !isOpen(entry.key));
      expect(gated.length).toBeGreaterThan(200);
      const stage = await Stage.open();
      const wrong: string[] = [];
      for (const entry of gated) {
        const line = summarize(await stage.probe(entry, caller));
        if (!refusals(caller).includes(line)) wrong.push(`${entry.key}: ${line}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    test(`${caller}: the public allowlist answers only what it should`, async () => {
      const stage = await Stage.open();
      const wrong: string[] = [];
      for (const entry of await publicFunctions()) {
        if (!isOpen(entry.key)) continue;
        const line = summarize(await stage.probe(entry, caller));
        const listed = OPEN[entry.key];
        const expected = typeof listed === "string" ? listed : listed?.[caller];
        if (line !== expected) wrong.push(`${entry.key}: ${line}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  }
});
