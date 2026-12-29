// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { heldReplyContent } from "@whirl/backend/convex/connectedApps/heldReply";
import { parseMessageError } from "@/lib/messages";
import { HeldReplyLine } from "./held-reply";

/* What a reply says while it waits for someone to sign in to an app again. */

const ACME = { serverId: "server-1", name: "Acme Jobs: \"North\", depot" };
const SHOP = { serverId: "server-2", name: "Shop Board" };
const line = (props: Partial<Parameters<typeof HeldReplyLine>[0]> = {}) =>
  renderToStaticMarkup(<HeldReplyLine apps={[SHOP]} back={false} onAnswer={() => {}} {...props} />);

test("the page reads back which apps a reply waits for, whatever they are called", () => {
  expect(parseMessageError(heldReplyContent([ACME, SHOP]))).toEqual({ kind: "sign_in_first", apps: [ACME, SHOP] });
  expect(parseMessageError("__SIGN_IN_FIRST__:[oops").kind).toBe("generic");
});

test("it says the message is kept, and offers to go on without the app", () => {
  expect(line()).toContain("Your message is saved. It&#x27;s answered once you sign in to Shop Board again.");
  expect(line()).toContain("Answer without it");
  expect(line({ apps: [SHOP, { ...ACME, name: "Acme Jobs" }] })).toContain("sign in to Shop Board and Acme Jobs again");
  expect(line({ back: true })).toContain("Answer now");
});

test("someone who only reads the chat gets no button", () => {
  const html = line({ onAnswer: undefined });
  expect(html).toContain("This message waits for a new sign-in to Shop Board.");
  expect(html).not.toContain("<button");
});
