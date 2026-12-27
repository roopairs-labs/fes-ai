// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

/* Stop sharing may only say the link is off once the server has turned it
   off. The control runs for real. The Convex hooks, the menu's popup, the
   confirm dialog and the toasts are stood in for, and only while this file's
   tests run. */

const threadId = "j57sharedchat000000000000000000a";
let active = true;
let menu = "";
let toasts: string[] = [];
let aheadOfTheServer: string[] = [];
let confirmStop: () => unknown;
let answer: { turnedOff: () => void; refused: () => void };

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useAction: (ref: never) => (active ? async () => null : convexReact.useAction(ref)),
  usePaginatedQuery: (ref: never, args: never, options: never) =>
    active
      ? { results: [{ id: threadId, shareId: "share1" }], status: "Exhausted", loadMore: () => {} }
      : convexReact.usePaginatedQuery(ref, args, options),
  useQuery: (ref: never, args: never) => (active ? [] : convexReact.useQuery(ref, args)),
  useQueries: (queries: never) => (active ? {} : convexReact.useQueries(queries)),
  useMutation: (ref: never) => {
    if (!active) return convexReact.useMutation(ref);
    const mutate = () =>
      new Promise((resolve, reject) => {
        answer = { turnedOff: () => resolve(null), refused: () => reject(new Error("Server Error")) };
      });
    return Object.assign(mutate, {
      withOptimisticUpdate: () => {
        aheadOfTheServer.push(getFunctionName(ref));
        return mutate;
      },
    });
  },
}));

const popover = { ...(await import("@/components/ui/popover")) };
mock.module("@/components/ui/popover", () => ({
  ...popover,
  PopoverContent: (props: Parameters<typeof popover.PopoverContent>[0]) =>
    active ? <div>{props.children}</div> : popover.PopoverContent(props),
}));

const { ConfirmDialog } = await import("@/components/confirm-dialog");
mock.module("@/components/confirm-dialog", () => ({
  ConfirmDialog: (props: Parameters<typeof ConfirmDialog>[0]) => {
    if (!active) return ConfirmDialog(props);
    confirmStop = props.onConfirm;
    return null;
  },
}));

const toastLib = { ...(await import("@/lib/toasts")) };
mock.module("@/lib/toasts", () => ({
  ...toastLib,
  showToast: (message: string, durationMs?: number) => {
    if (active) toasts.push(message);
    else toastLib.showToast(message, durationMs);
  },
}));

const { ThreadShare } = await import("./thread-share");

beforeEach(() => {
  toasts = [];
  aheadOfTheServer = [];
  menu = renderToStaticMarkup(<ThreadShare threadId={threadId} />);
});
afterAll(() => {
  active = false;
});

test("nothing says the link is off until the server has turned it off", async () => {
  const stopping = confirmStop();
  await Promise.resolve();
  expect(toasts).toEqual([]);
  expect(aheadOfTheServer).not.toContain("threads:unshareThread");

  answer.turnedOff();
  await stopping;
  expect(toasts).toEqual(["Sharing stopped. The link no longer works."]);
});

test("a failure says only that the link still works", async () => {
  const stopping = confirmStop();
  answer.refused();
  await stopping;
  expect(toasts).toEqual(["Couldn't stop sharing. The link still works."]);
});

test("Transcript opens the chat as plain text, in a new tab", () => {
  const link = menu.match(/<a [^>]*>(?=Transcript)/)?.[0];
  expect(link).toContain('href="/share/share1/raw"');
  expect(link).toContain('target="_blank"');
});
