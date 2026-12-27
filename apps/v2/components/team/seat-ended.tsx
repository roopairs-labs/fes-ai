import { FesLogo } from "@/components/fes-logo";

/** For someone who is no longer in a workspace. It doesn't know whether they
 *  left or were removed, or whether anyone is still there to invite them, so
 *  the words fit all of it. The way to the request form comes right below. */
export function SeatEnded({ workspaceName }: { workspaceName: string }) {
  return (
    <div className="flex flex-col items-center text-center">
      <FesLogo size={36} />
      <h1 className="mt-4 max-w-full text-xl font-semibold tracking-tight text-balance break-words">
        You&apos;re no longer in {workspaceName}
      </h1>
      <p className="mt-1 text-sm text-balance text-muted-foreground">
        Ask someone there for a new invite, or request access below.
      </p>
    </div>
  );
}
