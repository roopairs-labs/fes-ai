// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isValidElement } from "react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";
import { CompanyProfileView } from "../thread/fes/company-panel";
import { CompanySummaryCard } from "../thread/fes/company-summary-card";
import { FES_RENDERERS } from "../thread/fes/renderers";
import { FES_FIXTURES } from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { renderToStaticMarkup } from "react-dom/server";

import { TeamAccessContext } from "@/lib/team-context";
import { ALL_MODULES } from "@/lib/module-preferences";
import { WorkspaceModulesContext } from "@/lib/workspace-modules";
import type { AccessMe } from "@/lib/team-access";
import { NOT_SENT_LINE } from "./request-copy";
import { profileCompany } from "./request-prefill";
import { boundWorkspace, newRequestKey, sameRequestContext, RequestServiceButton } from "./request-service-button";
import { buildRequest, initialFields, RequestRecorded, RequestServiceForm } from "./request-service-form";

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const company = { name: "Bay Cold Service", phone: "(415) 555-0100", source: "fes" as const, slug: "bay-cold" };
const member: AccessMe = {
  signedIn: true,
  mode: "invite_only",
  member: { workspaceId: "w", workspaceName: "Acme", role: "member", email: "a@acme.com" },
  pendingRequest: null,
};

describe("request service button", () => {
  test("hidden without team membership (no provider, or signed in but not a member)", () => {
    expect(renderToStaticMarkup(<RequestServiceButton company={company} />)).toBe("");
    const noWorkspace = { ...member, member: { ...member.member!, workspaceId: null } };
    expect(
      renderToStaticMarkup(
        <TeamAccessContext.Provider value={noWorkspace}>
          <RequestServiceButton company={company} />
        </TeamAccessContext.Provider>,
      ),
    ).toBe("");
    const notMember = { ...member, member: null };
    expect(
      renderToStaticMarkup(
        <TeamAccessContext.Provider value={notMember}>
          <RequestServiceButton company={company} />
        </TeamAccessContext.Provider>,
      ),
    ).toBe("");
  });

  test("membership alone does not grant access to Requests", () => {
    const html = renderToStaticMarkup(
      <TeamAccessContext.Provider value={member}>
        <WorkspaceModulesContext.Provider value={{ kind: "ready", userId: "a", workspaceId: "w", role: "member", ...ALL_MODULES, requests: false }}>
          <RequestServiceButton company={company} />
        </WorkspaceModulesContext.Provider>
      </TeamAccessContext.Provider>,
    );
    expect(html).toBe("");
  });

  test("visible with a Requests grant, and opening it is a click, not a render", () => {
    const markup = renderToStaticMarkup(
      <TeamAccessContext.Provider value={member}>
        <WorkspaceModulesContext.Provider value={{ kind: "ready", userId: "a", workspaceId: "w", role: "member", ...ALL_MODULES, orders: false }}>
          <RequestServiceButton company={company} />
        </WorkspaceModulesContext.Provider>
      </TeamAccessContext.Provider>,
    );
    expect(markup).toContain('aria-label="Request service from Bay Cold Service"');
    expect(markup).not.toContain("<form");
  });
});

describe("request service binding", () => {
  test("an open dialog belongs to the workspace it opened in and ends on any change", () => {
    expect(boundWorkspace(null, { workspaceId: "w" })).toBeNull();
    expect(boundWorkspace("w", { workspaceId: "w" })).toBe("w");
    expect(boundWorkspace("w", { workspaceId: "w2" })).toBeNull();
    expect(boundWorkspace("w", null)).toBeNull();
    expect(boundWorkspace("w", { workspaceId: null })).toBeNull();
  });

  test("a different user, sign-out, or a different route abandons the open form", () => {
    expect(sameRequestContext("alice", "alice", "/thread/A", "/thread/A")).toBe(true);
    expect(sameRequestContext("alice", "bob", "/thread/A", "/thread/A")).toBe(false);
    expect(sameRequestContext("alice", null, "/thread/A", "/thread/A")).toBe(false);
    expect(sameRequestContext("alice", "alice", "/thread/A", "/thread/B")).toBe(false);
    expect(sameRequestContext("alice", "alice", "/thread/A", "/orders")).toBe(false);
  });

  test("directory and locator renderers use the saved message and phase, never a position-only fallback", () => {
    const listing = FES_FIXTURES.find((f) => f.id === "listings-one")!.phase;
    const locator = LOCATOR_FIXTURES.find((f) => f.id === "locator-mixed")!.phase;
    for (const [renderer, phase] of [
      [FES_RENDERERS.fes_listings, listing],
      [FES_RENDERERS.fes_locator, locator],
    ] as const) {
      const id = (messageId?: string, phaseIndex?: number) => {
        const element = renderer({
          phase,
          messageId,
          phaseIndex,
          order: 7,
          key: 0,
          animate: false,
          messageTerminal: true,
        });
        if (!isValidElement<{ savedPhase?: string }>(element)) throw new Error("Missing result card");
        return element.props.savedPhase;
      };
      expect(id("message", 0)).toBe(JSON.stringify(["message", 0]));
      expect(id("message", 1)).not.toBe(id("message", 0));
      expect(id(undefined, 0)).toBeUndefined();
      expect(id("message", undefined)).toBeUndefined();
    }
  });

  test("unidentified cards get separate fallback keys in the shape the server accepts", () => {
    const a = newRequestKey();
    const b = newRequestKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-zA-Z0-9_-]{8,72}$/);
  });
});

describe("the card for one company", () => {
  const result = FES_FIXTURES.find((f) => f.id === "company-full")!.phase.fes as FesResultFor<"fes_company">;
  const { output } = result;
  const listedAs = (types: string[]) => ({ ...output, company: { ...output.company, types } });
  const card = (types: string[]) =>
    renderToStaticMarkup(
      <TeamAccessContext.Provider value={member}>
        <WorkspaceModulesContext.Provider value={{ kind: "ready", userId: "a", workspaceId: "w", role: "member", ...ALL_MODULES, orders: false }}>
          <CompanySummaryCard result={{ ...result, output: listedAs(types) }} animate={false} savedPhase="saved" />
        </WorkspaceModulesContext.Provider>
      </TeamAccessContext.Provider>,
    );

  test("offers the form, unless the directory lists the company as something else", () => {
    const button = 'aria-label="Request service from United Service Technologies"';
    for (const types of [["Service Companies"], ["Parts Suppliers", "Service Companies"], []])
      expect(card(types)).toContain(button);
    expect(card(["Manufacturer Reps"])).not.toContain(button);
  });

  test("its profile offers the form too, with the name written out", () => {
    const profile = (types: string[]) =>
      renderToStaticMarkup(
        <TeamAccessContext.Provider value={member}>
          <WorkspaceModulesContext.Provider value={{ kind: "ready", userId: "a", workspaceId: "w", role: "member", agents: true, orders: false, requests: true }}>
            <CompanyProfileView profile={listedAs(types)} />
          </WorkspaceModulesContext.Provider>
        </TeamAccessContext.Provider>,
      );
    expect(text(profile(["Service Companies"]))).toContain("Request service");
    expect(text(profile(["Manufacturer Reps"]))).not.toContain("Request service");
  });

  test("keeps that button outside the one that opens the profile", () => {
    const [opensProfile, asks] = card(["Service Companies"]).split("</button>");
    expect(opensProfile.match(/<button/g)).toHaveLength(1);
    expect(asks.match(/<button/g)).toHaveLength(1);
  });

  test("gives the form the company's own number, then a location's", () => {
    const { slug, name } = output.company;
    const company = { slug, name, source: "fes", sourceLabel: "Listed by Jackson" };
    expect(profileCompany(output)).toEqual({ ...company, phone: "(510) 555-0142" });
    const branch = { ...output.locations[1]!, phone: "(916) 555-0177" };
    const noMainNumber = { ...output, contacts: output.contacts.slice(1), locations: [{ ...branch, phone: null }, branch] };
    expect(profileCompany(noMainNumber)).toEqual({ ...company, phone: "(916) 555-0177" });
    expect(profileCompany({ ...output, contacts: [], locations: [] })).toEqual(company);
  });
});

describe("request service dialog", () => {
  test("prefills company, phone, brand and ZIP and needs an explicit Submit", () => {
    let calls = 0;
    const markup = renderToStaticMarkup(
      <RequestServiceForm
        company={company}
        prefill={{ brand: "True", zip: "94122" }}
        onSubmit={async () => {
          calls += 1;
        }}
        onCancel={() => {}}
      />,
    );
    expect(calls).toBe(0);
    expect(markup).toContain('value="True"');
    expect(markup).toContain('value="94122"');
    expect(markup).toContain('href="tel:');
    const out = text(markup);
    expect(out).toContain("Call Bay Cold Service");
    expect(out).toContain(NOT_SENT_LINE);
    expect(markup.match(/type="submit"/g)?.length).toBe(1);
    expect(out).toContain("Submit request");
    expect(out).not.toMatch(/dispatch|booked|scheduled for you|sent to the company\b(?! automatically)/i);
    expect(out).not.toContain("\u2014");
  });

  test("saving locks all editable fields, cancel and submit inside the same native fieldset", () => {
    const render = (saving: boolean) =>
      renderToStaticMarkup(
        <RequestServiceForm company={company} saving={saving} onSubmit={async () => {}} onCancel={() => {}} />,
      );
    const locked = render(true);
    const fields = locked.match(/<fieldset[^>]* disabled=""[^>]*>([\s\S]*)<\/fieldset>/)?.[1];
    expect(fields).toBeDefined();
    for (const name of [
      "equipment",
      "brand",
      "model",
      "problem",
      "urgency",
      "siteName",
      "zip",
      "contactName",
      "contactPhone",
    ]) {
      expect(fields).toContain('name="' + name + '"');
    }
    expect(fields).toContain('type="submit"');
    expect(text(locked)).toContain("Saving");
    expect(render(false)).not.toMatch(/<fieldset[^>]* disabled/);
  });

  test("a recovered receipt offers a separate job without submitting one", () => {
    let starts = 0;
    const markup = renderToStaticMarkup(
      <RequestRecorded
        company={company}
        onDone={() => {}}
        onAnother={() => {
          starts++;
        }}
      />,
    );
    expect(text(markup)).toContain("Start another job");
    expect(markup).toContain('href="/requests"');
    expect(starts).toBe(0);
  });

  test("the form source has no effect that could submit on its own", () => {
    const src = readFileSync(new URL("./request-service-form.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/useEffect|autoFocus.*submit|requestSubmit|\.submit\(/);
  });

  test("validation blocks a half-filled request", () => {
    const fields = initialFields({ brand: "True" }, "Jo");
    expect(buildRequest(fields, company)).toEqual({ ok: false, message: "Pick how urgent it is." });
    expect(buildRequest({ ...fields, urgency: "today" }, company)).toMatchObject({ ok: false });
    const full = {
      ...fields,
      urgency: "today" as const,
      equipment: "Walk-in cooler",
      problem: "Warm box since 6am",
      zip: "94122",
      contactPhone: "415-555-0199",
    };
    const ok = buildRequest(full, company);
    expect(ok.ok).toBe(true);
  });

  test("a company with long details can still be requested", () => {
    const fields = {
      ...initialFields({ equipment: "Walk-in cooler", zip: "94122" }, "Jo"),
      urgency: "today" as const,
      problem: "Warm box since 6am",
      contactPhone: "415-555-0199",
    };
    const sourceLabel = `Listed by ${"Hobart, ".repeat(80)}True`;
    expect(buildRequest(fields, { ...company, slug: "a".repeat(150), sourceLabel })).toMatchObject({ ok: true });
  });

  test("a phone number with no link to dial is still shown", () => {
    const recorded = (phone?: string) =>
      renderToStaticMarkup(<RequestRecorded company={{ ...company, phone }} onDone={() => {}} />);
    const lettered = recorded("800-FIX-COLD");
    expect(text(lettered)).toContain("800-FIX-COLD");
    expect(lettered).not.toMatch(/No phone on file|tel:/);
    expect(text(recorded())).toContain("No phone on file for Bay Cold Service.");
  });

  test("after submit it says recorded, not sent, with a call link", () => {
    const out = text(renderToStaticMarkup(<RequestRecorded company={company} onDone={() => {}} />));
    expect(out).toContain("Request recorded for your team.");
    expect(out).toContain("FES AI does not contact the Service Company. Call them directly to arrange service.");
    expect(out).toContain("Call Bay Cold Service");
  });
});
