import { FesLogo } from "@/components/fes-logo";
import { AccountLine } from "./account-line";

/** For someone who came from a host app (docs/fes/cloud/host-app-sign-in.md) and
 *  whose session there has ended. It doesn't know why, so the words fit AI being
 *  turned off as well as a session that ran out. */
export function HostSessionEnded({ app }: { app: string }) {
  return (
    <div role="alert" className="flex flex-col items-center text-center">
      <FesLogo size={36} />
      <h1 className="mt-4 max-w-full text-xl font-semibold tracking-tight text-balance break-words">
        Your session from {app} has ended
      </h1>
      <p className="mt-1 text-sm text-balance text-muted-foreground">
        Open FES AI from {app} again. If that doesn&apos;t work, ask an admin there whether AI is turned on.
      </p>
      <AccountLine />
    </div>
  );
}
