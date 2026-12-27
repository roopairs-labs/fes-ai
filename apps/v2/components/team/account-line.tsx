"use client";

import { useClerk, useUser } from "@clerk/nextjs";

import { Button } from "@/components/ui/button";
import { useSignOut } from "@/lib/team-context";

const ACTION = "text-foreground coarse:h-9 coarse:px-3";

/** Who is signed in, with a way into their account and a way out. For people
 *  without a seat, who can't reach Settings. */
export function AccountLine() {
  const clerk = useClerk();
  const signOut = useSignOut();
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  return (
    <div className="mt-6 flex flex-wrap items-center justify-center gap-1 text-center text-xs text-muted-foreground">
      {email && <span className="max-w-full break-words">Signed in as {email}</span>}
      <span className="flex">
        <Button variant="ghost" size="xs" className={ACTION} onClick={() => clerk.openUserProfile()}>
          Account
        </Button>
        <Button variant="ghost" size="xs" className={ACTION} onClick={signOut}>
          Sign out
        </Button>
      </span>
    </div>
  );
}
