// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";

import { PresenceContext } from "motion/react";
import { act, type ReactNode } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import type { MessagePhase } from "@/lib/messages";
import { OpenChat } from "@/lib/open-chat";

/* A file opens by itself while it's being written, and at no other time. The
   cards run for real; only their read of the file is stood in for. */

let active = false;
/** What each file's read answers. A file that isn't here is still loading. */
const rows = new Map<string, unknown>();

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useQuery: (query: never, args: never) =>
    active
      ? rows.get(Object.values(args as Record<string, string>)[0])
      : convex.useQuery(query, args),
  useQueries: (requests: Record<string, { args: Record<string, string> }>) =>
    active
      ? Object.fromEntries(Object.entries(requests).map(([key, { args }]) => [key, rows.get(Object.values(args)[0])]))
      : convex.useQueries(requests as never),
}));

const { closeArtifactPanel, useArtifactPanel } = await import("@/lib/artifact-panel");
const { DocumentCard } = await import("./document-card");
const { HtmlCard } = await import("./html-card");

beforeAll(() => {
  active = true;
});
afterEach(() => {
  closeArtifactPanel();
  rows.clear();
});
afterAll(() => {
  active = false;
});

function OpenFile() {
  const { target } = useArtifactPanel();
  if (target?.kind === "html") return <p>Open: {target.htmlId}</p>;
  if (target?.kind === "document") return <p>Open: {target.documentId}</p>;
  return <p>Nothing open</p>;
}

const pageCard = (phase: Partial<MessagePhase>, messageTerminal: boolean) => (
  <>
    <OpenFile />
    <HtmlCard
      phase={{ type: "html", mode: "full", title: "Training page", ...phase } as MessagePhase}
      messageTerminal={messageTerminal}
    />
  </>
);
const documentCard = (phase: Partial<MessagePhase>, messageTerminal: boolean) => (
  <>
    <OpenFile />
    <DocumentCard
      phase={{ type: "document", title: "Kitchen walk", ...phase } as MessagePhase}
      messageTerminal={messageTerminal}
    />
  </>
);
const pageRow = (status: string) => ({ kind: "full", title: "Training page", content: "<h1>Dish room</h1>", status });

test("a finished page stays closed while its old chat loads", async () => {
  const card = () => pageCard({ htmlId: "old-page" }, true);
  const screen = await mountInTest(card());
  expect(screen.text()).toContain("Nothing open");

  rows.set("old-page", pageRow("complete"));
  await screen.render(card());
  expect(screen.text()).toBe("Nothing open Training page HTML page Open");
  await screen.unmount();
});

test("a finished page stays closed when the reply around it is still going", async () => {
  const card = () => pageCard({ htmlId: "first-page" }, false);
  const screen = await mountInTest(card());
  rows.set("first-page", pageRow("complete"));
  await screen.render(card());
  expect(screen.text()).toBe("Nothing open Training page HTML page Open");
  await screen.unmount();
});

test("a page opens while it's being written, and only the first time", async () => {
  const card = () => pageCard({ htmlId: "new-page", pending: true }, false);
  const screen = await mountInTest(card());
  rows.set("new-page", pageRow("streaming"));
  await screen.render(card());
  expect(screen.text()).toContain("Open: new-page");

  await act(async () => closeArtifactPanel());
  rows.set("new-page", { ...pageRow("streaming"), content: "<h1>Dish room</h1><p>Scrape, rack, run.</p>" });
  await screen.render(card());
  expect(screen.text()).toContain("Nothing open");
  await screen.unmount();
});

test("a page opens as soon as the reply starts it, before its row is read", async () => {
  const screen = await mountInTest(pageCard({ htmlId: "first-words", pending: true }, false));
  expect(screen.text()).toContain("Open: first-words");
  await screen.unmount();
});

test("a page from a reply that broke off stays closed", async () => {
  const card = () => pageCard({ htmlId: "half-a-page", pending: true }, true);
  const screen = await mountInTest(card());
  expect(screen.text()).toContain("Nothing open");

  rows.set("half-a-page", pageRow("streaming"));
  await screen.render(card());
  expect(screen.text()).toBe("Nothing open Training page HTML page Open");
  await screen.unmount();
});

test("a document opens while it's being written, but not from a reply that broke off", async () => {
  const screen = await mountInTest(documentCard({ documentId: "broken-off", pending: true }, true));
  expect(screen.text()).toContain("Nothing open");

  await screen.render(documentCard({ documentId: "new-document", pending: true }, false));
  expect(screen.text()).toContain("Open: new-document");
  await screen.unmount();
});

/** The fade in chat-view.tsx: the chat that was left stays on the page until
 *  it's done. */
const fadingChat = (isPresent: boolean, children: ReactNode) => (
  <PresenceContext value={{ id: "chat", isPresent, register: () => () => {} }}>
    <OpenChat>{children}</OpenChat>
  </PresenceContext>
);

test.each([
  ["a page", pageCard({ htmlId: "late-page", pending: true }, false), "Open: late-page"],
  ["a document", documentCard({ documentId: "late-document", pending: true }, false), "Open: late-document"],
])("%s that starts in the chat you just left doesn't open beside the next one", async (_what: string, card: ReactNode, opened: string) => {
  const left = await mountInTest(fadingChat(true, <OpenFile />));
  await left.render(fadingChat(false, <OpenFile />));
  await left.render(fadingChat(false, card));
  expect(left.text()).toContain("Nothing open");
  await left.unmount();

  /* Back in that chat, it opens as it would have. */
  const back = await mountInTest(fadingChat(true, card));
  expect(back.text()).toContain(opened);
  await back.unmount();
});

test.each([
  ["a page", pageCard({ htmlId: "page-on-return", pending: true }, false), "Open: page-on-return"],
  ["a document", documentCard({ documentId: "document-on-return", pending: true }, false), "Open: document-on-return"],
])("%s opens if you're back before its chat has left the page", async (_what: string, card: ReactNode, opened: string) => {
  const screen = await mountInTest(fadingChat(true, <OpenFile />));
  await screen.render(fadingChat(false, card));
  expect(screen.text()).toContain("Nothing open");

  await screen.render(fadingChat(true, card));
  expect(screen.text()).toContain(opened);
  await screen.unmount();
});
