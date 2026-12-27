// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

/* The share page runs for real. The Convex hooks, the router and the wait for
   the message rows' code are stood in for, and only while this file's tests
   run. */

const photo = { id: "hidden-1", name: "Photo", type: "image/*", size: 0, skippedReason: "Hidden in shared chats" };
const question = { id: "1", role: "user", content: "", createdAt: 1, artifacts: [], images: [], attachments: [photo] };
const chat = { title: "Cooler parts", messages: [question], documents: {}, visualizations: {} };
let active = true;

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () => (active ? { isAuthenticated: false, isLoading: false } : convexReact.useConvexAuth()),
  useMutation: (ref: never) => (active ? async () => null : convexReact.useMutation(ref)),
  useQueries: (queries: never) => (active ? {} : convexReact.useQueries(queries)),
  useQuery: (ref: never, args: never) => {
    if (!active) return convexReact.useQuery(ref, args);
    return getFunctionName(ref) === "threads:getSharedThread" ? chat : undefined;
  },
}));

const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
}));

const rows = await import("@/components/thread/message-row");
const onDemandLib = { ...(await import("@/lib/on-demand")) };
mock.module("@/lib/on-demand", () => ({
  ...onDemandLib,
  useOnDemand: (code: never) => (active ? rows : onDemandLib.useOnDemand(code)),
}));

const { SharedThread } = await import("./shared-thread");

afterAll(() => {
  active = false;
});

test("a question that was only a photo says one was there", () => {
  const page = renderToStaticMarkup(<SharedThread shareId="share1" />);
  expect(page).toMatch(/>Photo<.*>Hidden in shared chats</);
});

test("Transcript opens the chat as plain text", () => {
  const page = renderToStaticMarkup(<SharedThread shareId="share1" />);
  const link = page.match(/<a [^>]*aria-label="Transcript"[^>]*>/)?.[0];
  expect(page).toContain("Cooler parts");
  expect(link).toContain('href="/share/share1/raw"');
});
