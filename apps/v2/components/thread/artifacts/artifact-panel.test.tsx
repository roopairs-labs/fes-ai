// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { FixtureArtifactsProvider, type LiveDocument } from "@/lib/live-artifacts";

/* The panel with a document open, on a computer's screen. Only what a server
   render can't have is stood in for, and only while this file's tests run: the
   screen, which document is open, and saving. */

const DOCUMENT = "doc";
let active = true;

const panelLib = { ...(await import("@/lib/artifact-panel")) };
mock.module("@/lib/artifact-panel", () => ({
  ...panelLib,
  useArtifactPanel: () =>
    active
      ? { target: { kind: "document", documentId: DOCUMENT }, fullscreen: false }
      : panelLib.useArtifactPanel(),
}));

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useMutation: (ref: never) => (active ? async () => null : convexReact.useMutation(ref)),
  useQuery: (ref: never, args: never) => (active ? undefined : convexReact.useQuery(ref, args)),
  useQueries: (requests: never) => (active ? {} : convexReact.useQueries(requests)),
}));

const { ArtifactPanel } = await import("./artifact-panel");

const page = globalThis as { window?: unknown };
const realWindow = page.window;
beforeAll(() => {
  page.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) });
});
afterAll(() => {
  active = false;
  page.window = realWindow;
});

const panelFor = (documents: Record<string, LiveDocument>) =>
  renderToStaticMarkup(
    <FixtureArtifactsProvider value={{ documents, html: {} }}>
      <ArtifactPanel />
    </FixtureArtifactsProvider>,
  );

test("a document that is gone has nothing to download", () => {
  const gone = panelFor({});
  expect(gone).toContain("This document isn&#x27;t available anymore.");
  expect(gone).not.toContain("Download");

  const open = panelFor({ [DOCUMENT]: { title: "Cooler plan", content: "Clean the coil." } });
  expect(open).toContain("Cooler plan");
  expect(open).toContain("Download");
});
