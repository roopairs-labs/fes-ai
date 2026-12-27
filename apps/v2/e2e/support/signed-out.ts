import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName, type FunctionReturnType } from "convex/server";

import { CLERK_HOST } from "./server";

/* Typed by the real query: a field added, renamed or removed there fails the
   typecheck here. */
export const SIGNED_OUT: FunctionReturnType<typeof api.membership.access.me> = {
  signedIn: false,
  mode: "invite_only",
  platformAdmin: false,
  member: null,
  endedSeat: null,
  pendingRequest: null,
  email: null,
  invites: [],
};

/** Makes the visitor signed out on the invite-only site, with no Clerk and no
 *  backend running. The home page shows nothing until Clerk's script and the
 *  `me` query have both answered, so both are answered here, inside the
 *  browser. Call it before the first `page.goto`. */
export async function visitSignedOut(
  page: Page,
  answers: Record<string, unknown> = {},
): Promise<void> {
  await page.route(`https://${CLERK_HOST}/**`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: `(${signedOutClerk})()`,
    }),
  );
  await answerQueries(page, {
    [getFunctionName(api.membership.access.me)]: SIGNED_OUT,
    ...answers,
  });
}

/** Runs in the page in place of Clerk's script. It has the parts of
 *  `window.Clerk` that @clerk/nextjs reads when nobody is signed in. */
function signedOutClerk() {
  const nobody = { client: {}, session: null, user: null, organization: null };
  const signIn = { signIn: {}, errors: {}, fetchStatus: "idle" };
  const signUp = { signUp: {}, errors: {}, fetchStatus: "idle" };
  Object.assign(window, {
    __internal_ClerkUICtor: class {},
    Clerk: {
      ...nobody,
      loaded: false,
      async load() {
        this.loaded = true;
      },
      addListener: () => () => {},
      __internal_lastEmittedResources: nobody,
      __internal_state: {
        signInSignal: () => signIn,
        signUpSignal: () => signUp,
        __internal_effect: () => () => {},
      },
    },
  });
}

type ClientMessage =
  | { type: "Connect" }
  | {
      type: "ModifyQuerySet";
      newVersion: number;
      modifications: { type: "Add" | "Remove"; queryId: number; udfPath: string }[];
    };

/** Plays the server in Convex's sync protocol for a page that only reads
 *  (convex/src/browser/sync/protocol.ts). A query without an answer here
 *  stays loading. */
async function answerQueries(page: Page, answers: Record<string, unknown>) {
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    let version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
    socket.onMessage((raw) => {
      const message: ClientMessage = JSON.parse(String(raw));
      if (message.type !== "ModifyQuerySet") return;
      const endVersion = { ...version, querySet: message.newVersion };
      const updates = message.modifications
        .filter(({ type, udfPath }) => type === "Add" && udfPath in answers)
        .map(({ queryId, udfPath }) => ({
          type: "QueryUpdated",
          queryId,
          value: answers[udfPath],
          logLines: [],
          journal: null,
        }));
      socket.send(
        JSON.stringify({
          type: "Transition",
          startVersion: version,
          endVersion,
          modifications: updates,
        }),
      );
      version = endVersion;
    });
  });
}
