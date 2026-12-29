import { IconLoader2 } from "@tabler/icons-react";
import Link from "next/link";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";

export type HostSignInFace =
  | "signing_in"
  | "someone_else"
  | "refused"
  | "wait"
  | "second_step"
  | "unreachable"
  | "still_signed_in";

type Words = { title: string; body: string };

function wordsFor(face: HostSignInFace, app: string, accountEmail?: string): Words {
  switch (face) {
    case "signing_in":
      return { title: "Signing you in…", body: "" };
    case "someone_else":
      return {
        title: "Switch accounts?",
        body: `You're signed in${accountEmail ? ` as ${accountEmail}` : ""}. ${app} opened FES AI for a different account.`,
      };
    case "refused":
      return { title: "That sign-in didn't work", body: "Go back to the app you came from and open FES AI again." };
    case "wait":
      return { title: "Too many tries", body: "Wait a minute, then go back to the app you came from and open FES AI again." };
    case "second_step":
      return { title: "One more step", body: "Your account asks for a code when you sign in. Sign in here to enter it." };
    case "unreachable":
      return { title: "Couldn't reach FES AI", body: "Check your connection, then try again." };
    case "still_signed_in":
      return { title: "Couldn't sign you out", body: "You're still signed in. Check your connection, then try again." };
  }
}

/** What the page says at each point, with nothing of its own to remember. */
export function HostSignInCard({
  face,
  app = "Another app",
  accountEmail,
  signedIn,
  onSwitch,
  onKeep,
  onRetry,
}: {
  face: HostSignInFace;
  app?: string;
  accountEmail?: string;
  signedIn: boolean;
  onSwitch: () => void;
  onKeep: () => void;
  onRetry: () => void;
}) {
  const { title, body } = wordsFor(face, app, accountEmail);
  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-background px-5 py-10">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <FesLogo size={36} />
        <div role={face === "signing_in" ? "status" : "alert"} className="mt-4 w-full">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {body && <p className="mt-1 text-sm text-balance break-words text-muted-foreground">{body}</p>}
        </div>
        {face === "signing_in" ? (
          <IconLoader2 size={20} aria-hidden className="mt-6 animate-spin text-muted-foreground" />
        ) : face === "someone_else" ? (
          <div className="mt-5 flex w-full flex-col gap-2">
            <Button onClick={onSwitch} className="h-10 w-full">
              Switch account
            </Button>
            <Button variant="outline" onClick={onKeep} className="h-10 w-full">
              Stay signed in
            </Button>
          </div>
        ) : face === "unreachable" || face === "still_signed_in" ? (
          <Button onClick={onRetry} className="mt-5 h-10 w-full">
            Try again
          </Button>
        ) : (
          /* A link, so it works as soon as the page shows. */
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href={signedIn ? "/" : "/sign-in"} replace />}
            className="mt-5 h-10 w-full"
          >
            {signedIn ? "Go to FES AI" : "Sign in"}
          </Button>
        )}
      </div>
    </main>
  );
}
