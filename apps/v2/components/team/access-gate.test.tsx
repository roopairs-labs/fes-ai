// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { accessGate, type AccessMe } from "@/lib/team-access";
import {
  AccessGateView,
  accessRequestArgs,
  accessRequestProblem,
  BetaLanding,
  PENDING_COPY,
  PENDING_EMAIL_COPY,
  RequestAccessForm,
  RequestAccessScreen,
} from "./access-gate";

const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = () => {};
const me = (over: Partial<AccessMe>): AccessMe => ({
  signedIn: true,
  mode: "invite_only",
  member: null,
  pendingRequest: null,
  ...over,
});

function gate(value: AccessMe | undefined) {
  return text(
    renderToStaticMarkup(
      <AccessGateView state={accessGate(value)} landing={<p>LANDING</p>} requestAccess={<p>REQUEST</p>}>
        <p>CHAT APP</p>
      </AccessGateView>,
    ),
  );
}

describe("access gate render", () => {
  test("public mode renders the app unchanged, signed in or out (and nothing mounts before me loads)", () => {
    expect(gate(me({ mode: "public", signedIn: false }))).toContain("CHAT APP");
    expect(gate(me({ mode: "public" }))).toContain("CHAT APP");
    expect(gate(undefined)).not.toContain("CHAT APP");
  });

  test("an error or timeout shows Couldn't check your access with Retry, not the app", () => {
    const out = text(
      renderToStaticMarkup(
        <AccessGateView state={accessGate(undefined, { failed: true })} landing={null} requestAccess={null} onRetry={noop}>
          <p>CHAT APP</p>
        </AccessGateView>,
      ),
    );
    expect(out).toContain("Couldn't check your access");
    expect(out).toContain("Retry");
    expect(out).not.toContain("CHAT APP");
  });

  test("invite only never shows the chat to a signed-out visitor or a non-member", () => {
    const out = gate(me({ signedIn: false }));
    expect(out).toContain("LANDING");
    expect(out).not.toContain("CHAT APP");
    const pending = gate(me({}));
    expect(pending).toContain("REQUEST");
    expect(pending).not.toContain("CHAT APP");
  });

  test("invite only lets a member in", () => {
    const member = { workspaceId: "w", workspaceName: "Acme", role: "member" as const, email: "a@b.co" };
    expect(gate(me({ member }))).toContain("CHAT APP");
  });

  test("the landing page names the product, says private beta, and offers both ways in", () => {
    const out = text(renderToStaticMarkup(<BetaLanding onRequestAccess={noop} onSignIn={noop} />));
    expect(out).toContain("FES AI");
    expect(out).toContain("Private beta");
    expect(out).toContain("Request beta access");
    expect(out).toContain("Sign in");
    expect(out).not.toContain("\u2014");
  });
});

describe("request access form", () => {
  test("has name, company, role and note fields and a submit button", () => {
    const markup = renderToStaticMarkup(<RequestAccessForm onSubmit={async () => {}} />);
    for (const name of ["name", "company", "role", "note"]) expect(markup).toContain(`name="${name}"`);
    expect(markup).toContain('type="submit"');
    expect(markup).not.toContain("\u2014");
  });

  test("name is required and empty optional fields are left out", () => {
    const empty = { name: "  ", company: "", role: "", note: "" };
    expect(accessRequestProblem(empty)).toBe("Your name is required.");
    expect(accessRequestProblem({ ...empty, name: "Jo", note: "x".repeat(1001) })).toContain("too long");
    expect(accessRequestArgs({ name: " Jo ", company: " Acme ", role: "", note: " " })).toEqual({
      name: "Jo",
      company: "Acme",
    });
  });

  test("a denied request does not promise pending review", () => {
    const out = text(renderToStaticMarkup(
      <RequestAccessScreen
        me={me({ pendingRequest: { status: "denied", createdAt: 1 } })}
        onSubmit={async () => {}}
        onAskAgain={async () => {}}
      />,
    ));
    expect(out).toContain("Your request wasn't approved");
    expect(out).not.toContain(PENDING_COPY);
  });

  test("a pending request shows the thanks line, not the form", () => {
    const out = text(
      renderToStaticMarkup(
        <RequestAccessScreen
          me={me({ pendingRequest: { status: "pending", createdAt: 1 } })}
          onSubmit={async () => {}}
          onAskAgain={async () => {}}
        />,
      ),
    );
    expect(out).toContain(PENDING_COPY);
    expect(PENDING_COPY).not.toContain("email");
    expect(out).not.toContain('type="submit"');
  });

  test("with invite emails on, it promises an email for a yes only", () => {
    const out = text(
      renderToStaticMarkup(
        <RequestAccessScreen
          me={me({ pendingRequest: { status: "pending", createdAt: 1 } })}
          onSubmit={async () => {}}
          onAskAgain={async () => {}}
          emailOn
        />,
      ),
    );
    expect(out).toContain(PENDING_EMAIL_COPY);
    expect(PENDING_EMAIL_COPY).toContain("If we approve");
    expect(out).not.toContain(PENDING_COPY);
  });
});

describe("shared links in invite only mode", () => {
  test("a signed-out visitor gets the landing page, never the shared content", () => {
    const out = text(
      renderToStaticMarkup(
        <AccessGateView
          state={accessGate(me({ signedIn: false }))}
          landing={<BetaLanding onRequestAccess={noop} onSignIn={noop} />}
          requestAccess={<p>REQUEST</p>}
        >
          <p>SHARED CHAT CONTENT</p>
        </AccessGateView>,
      ),
    );
    expect(out).toContain("Private beta");
    expect(out).toContain("Request beta access");
    expect(out).toContain("Sign in");
    expect(out).not.toContain("SHARED CHAT CONTENT");
  });

  test("direct file links wait for access before mounting the requested file", async () => {
    const { ShareAccessGate } = await import("./access-gate-connected");
    const { default: DocPage } = await import("../../app/doc/[shortId]/page");
    const { default: VisualPage } = await import("../../app/visual/[shortId]/page");
    const { SharedDocument } = await import("../share/shared-document");
    const { SharedVisual } = await import("../share/shared-visual");
    for (const [Page, Content] of [[DocPage, SharedDocument], [VisualPage, SharedVisual]] as const) {
      const page = await Page({ params: Promise.resolve({ shortId: "sample" }) });
      expect(page.type).toBe(ShareAccessGate);
      expect(page.props.children.type).toBe(Content);
      expect(page.props.children.props.shortId).toBe("sample");
    }
  });

  test("both chat pages render inside the access gate, and the raw transcript route refuses with 403", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["../../app/share/[shareId]/page.tsx", "../../app/share/[shareId]/raw/page.tsx"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src).toMatch(/<ShareAccessGate>\s*<Shared(Thread|Transcript) shareId=\{shareId\} \/>\s*<\/ShareAccessGate>/);
    }
    const route = readFileSync(new URL("../../app/share/[shareId]/raw.md/route.ts", import.meta.url), "utf8");
    expect(route).toContain("status: 403");
  });
});
