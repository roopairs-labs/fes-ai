import type { Locator, Page } from "@playwright/test";

import { visitSignedOut } from "../support/signed-out";

export const MIN_PASSWORD = 15;
/** The one code Clerk takes, once. */
export const CODE = "424242";
/** Right for signing in, but found in a known leak. */
export const LEAKED_PASSWORD = "correct-but-leaked";

/** Clerk's words when it says no. */
export const REFUSED = {
  password: "Password is incorrect. Try again, or use another method.",
  code: "Incorrect code.",
  email: "That email address is taken. Please try another.",
  leaked: "Password has been found in an online data breach. For account safety, please use a different password.",
  tooMany: "Too many requests. Please try again in a bit.",
  unverified: "Verify your email address first.",
  unknown: "Couldn't find your account.",
  signedIn: "You're already signed in.",
};

/** What the app says when there's no connection. */
export const OFFLINE = "You're offline. Check your connection and try again.";

/** Opens the dialog from the home page with the keyboard, with a stand-in for
 *  Clerk. Signing in with the password "right" moves on to an emailed code. It
 *  sends three codes, then no more. */
export async function openDialog(
  page: Page,
  opener: "Sign in" | "Request beta access",
  { google = false, emailCode = true } = {},
) {
  await visitSignedOut(page);
  await page.goto("/");
  const button = page.getByRole("button", { name: opener, exact: true });
  await button.waitFor();
  await page.evaluate(standInForClerk, {
    refused: REFUSED,
    minPassword: MIN_PASSWORD,
    goodCode: CODE,
    leakedPassword: LEAKED_PASSWORD,
    google,
    emailCode,
  });
  await button.press("Enter");
  return { button, dialog: page.getByRole("dialog") };
}

/** What the stand-in has been asked for so far. */
type Asked = { codes: number; reset?: object };

export function askedOfClerk(page: Page) {
  return page.evaluate(() => (window as unknown as { Clerk: { asked: Asked } }).Clerk.asked);
}

type Trouble = { loseNext?: boolean; signedInElsewhere?: boolean };

/** The next request gets lost and nobody says so. Clerk keeps a lost request to
 *  itself in browsers it takes for bots, like the one inside Instagram, and
 *  those still count as online. */
export function loseNextRequest(page: Page) {
  return page.evaluate(() => {
    (window as unknown as { Clerk: Trouble }).Clerk.loseNext = true;
  });
}

/** Someone signs in from another tab. Clerk doesn't tell this one, it only
 *  refuses to start another sign-in. */
export function signInElsewhere(page: Page) {
  return page.evaluate(() => {
    (window as unknown as { Clerk: Trouble }).Clerk.signedInElsewhere = true;
  });
}

/** Collects what a screen reader reads out of a live region from now on. Like
 *  Orca, it skips a message that matches the last one. */
export async function listenTo(region: Locator) {
  const heard = await region.evaluateHandle((node) => {
    const messages: string[] = [];
    let last = node.textContent;
    new MutationObserver(() => {
      if (!node.textContent || node.textContent === last) return;
      last = node.textContent;
      messages.push(last);
    }).observe(node, { characterData: true, childList: true, subtree: true });
    return messages;
  });
  return async () => (await heard.jsonValue()).map((message) => message.trim());
}

/** Runs in the page. */
function standInForClerk({
  refused,
  minPassword,
  goodCode,
  leakedPassword,
  google,
  emailCode,
}: {
  refused: typeof REFUSED;
  minPassword: number;
  goodCode: string;
  leakedPassword: string;
  google: boolean;
  emailCode: boolean;
}) {
  const { Clerk } = window as unknown as {
    Clerk: Trouble & {
      asked: Asked;
      __internal_environment?: unknown;
      __internal_state: {
        signInSignal: () => { signIn: Record<string, unknown> };
        signUpSignal: () => { signUp: Record<string, unknown> };
      };
    };
  };
  const asked: Asked = { codes: 0 };
  Clerk.asked = asked;
  Clerk.__internal_environment = {
    userSettings: {
      authenticatableSocialStrategies: google ? ["oauth_google"] : [],
      attributes: {
        email_address: { used_for_first_factor: true, first_factors: emailCode ? ["email_code"] : [] },
      },
      passwordSettings: { min_length: minPassword },
    },
  };

  /* Clerk's own check for its errors looks at `kind`. */
  class Refusal {
    static kind = "ClerkAPIResponseError";
    errors: { code: string }[];
    constructor(
      readonly longMessage: string,
      code = "",
    ) {
      this.errors = [{ code }];
    }
  }
  const answer = (error: Refusal | null = null) =>
    new Promise((resolve) => setTimeout(resolve, 300, { error }));
  /* With no connection Clerk does nothing, and reports no error either. */
  const online =
    <Args extends unknown[]>(call: (...args: Args) => unknown) =>
    (...args: Args) => {
      const lost = !navigator.onLine || Clerk.loseNext;
      Clerk.loseNext = false;
      return lost ? answer() : call(...args);
    };
  const starting = <Args extends unknown[]>(call: (...args: Args) => unknown) =>
    online((...args: Args) =>
      Clerk.signedInElsewhere ? answer(new Refusal(refused.signedIn, "session_exists")) : call(...args),
    );
  const leaked = () => answer(new Refusal(refused.leaked, "form_password_pwned"));
  const sendCode = online(() => {
    asked.codes += 1;
    return answer(asked.codes > 3 ? new Refusal(refused.tooMany) : null);
  });

  const { signIn } = Clerk.__internal_state.signInSignal();
  Object.assign(signIn, {
    status: "needs_identifier",
    supportedSecondFactors: [{ strategy: "email_code" }],
    password: starting(({ password }: { password: string }) => {
      if (password === leakedPassword) return leaked();
      if (password !== "right") return answer(new Refusal(refused.password));
      signIn.status = "needs_second_factor";
      return answer();
    }),
    emailCode: {
      sendCode: starting(({ emailAddress = "" }: { emailAddress?: string } = {}) => {
        if (emailAddress.startsWith("nobody")) return answer(new Refusal(refused.unknown));
        signIn.identifier ||= emailAddress;
        return sendCode();
      }),
      verifyCode: online(({ code }: { code: string }) => {
        if (code !== goodCode) return answer(new Refusal(refused.code));
        const secured = String(signIn.identifier).startsWith("secured");
        signIn.status = secured ? "needs_second_factor" : "complete";
        return answer();
      }),
    },
    mfa: {
      sendEmailCode: sendCode,
      verifyEmailCode: () => answer(new Refusal(refused.code)),
    },
    create: starting(() => {
      signIn.status = "needs_first_factor";
      return answer();
    }),
    sso: starting(() => answer()),
    resetPasswordEmailCode: {
      async sendCode() {
        if (signIn.status === "needs_identifier") throw new Error("Cannot reset password without a sign in.");
        return sendCode();
      },
      verifyCode: online(({ code }: { code: string }) => {
        if (code !== goodCode || signIn.status === "needs_new_password") {
          return answer(new Refusal(refused.code));
        }
        signIn.status = "needs_new_password";
        return answer();
      }),
      submitPassword: online(({ password, ...options }: { password: string }) => {
        if (signIn.status !== "needs_new_password") return answer(new Refusal(refused.unverified));
        if (password === leakedPassword) return leaked();
        signIn.status = "complete";
        asked.reset = options;
        return answer();
      }),
    },
    finalize: () => answer(),
  });

  const { signUp } = Clerk.__internal_state.signUpSignal();
  Object.assign(signUp, {
    create: ({ emailAddress }: { emailAddress: string }) =>
      answer(emailAddress.startsWith("taken") ? new Refusal(refused.email) : null),
    sso: () => answer(),
    verifications: { sendEmailCode: sendCode },
  });
}
