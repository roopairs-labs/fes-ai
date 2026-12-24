// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

import { TeamAccessContext } from "@/lib/team-context";
import { WorkspaceModulesContext } from "@/lib/workspace-modules";
import type { AccessMe } from "@/lib/team-access";
import { NOT_SENT_LINE } from "./request-copy";
import { boundWorkspace, newRequestKey, RequestServiceButton } from "./request-service-button";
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
        <WorkspaceModulesContext.Provider value={{ kind: "ready", orders: true, requests: false }}>
          <RequestServiceButton company={company} />
        </WorkspaceModulesContext.Provider>
      </TeamAccessContext.Provider>,
    );
    expect(html).toBe("");
  });

  test("visible with a Requests grant, and opening it is a click, not a render", () => {
    const markup = renderToStaticMarkup(
      <TeamAccessContext.Provider value={member}>
        <WorkspaceModulesContext.Provider value={{ kind: "ready", orders: false, requests: true }}>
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

  test("each opened form gets its own key in the shape the server accepts", () => {
    const a = newRequestKey();
    const b = newRequestKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-zA-Z0-9_-]{8,72}$/);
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

  test("after submit it says recorded, not sent, with a call link", () => {
    const out = text(renderToStaticMarkup(<RequestRecorded company={company} onDone={() => {}} />));
    expect(out).toContain("Request recorded for your team.");
    expect(out).toContain("FES AI does not contact the Service Company. Call them directly to arrange service.");
    expect(out).toContain("Call Bay Cold Service");
  });
});
