// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/* The share page runs for real, on a chat with no messages. The Convex hooks,
   the router and the wait for the message rows' code are stood in for, and
   only while this file's tests run. */

const chat = { title: "Cooler parts", messages: [], documents: {}, visualizations: {} };
let active = true;

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () => (active ? { isAuthenticated: false, isLoading: false } : convexReact.useConvexAuth()),
  useMutation: (ref: never) => (active ? async () => null : convexReact.useMutation(ref)),
  useQuery: (ref: never, args: never) => (active ? chat : convexReact.useQuery(ref, args)),
}));

const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
}));

const onDemandLib = { ...(await import("@/lib/on-demand")) };
mock.module("@/lib/on-demand", () => ({
  ...onDemandLib,
  useOnDemand: (code: never) => (active ? {} : onDemandLib.useOnDemand(code)),
}));

const { SharedThread } = await import("./shared-thread");

afterAll(() => {
  active = false;
});

test("Transcript opens the chat as plain text", () => {
  const page = renderToStaticMarkup(<SharedThread shareId="share1" />);
  const link = page.match(/<a [^>]*aria-label="Transcript"[^>]*>/)?.[0];
  expect(page).toContain("Cooler parts");
  expect(link).toContain('href="/share/share1/raw"');
});
