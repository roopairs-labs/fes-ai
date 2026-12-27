import { Button } from "@/components/ui/button";
import { FesLogo } from "@/components/fes-logo";

export function NotAvailable() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <FesLogo size={32} />
      <div>
        <div className="text-[15px]/5 font-medium">
          This conversation isn&apos;t available
        </div>
        <div className="mt-1 text-[13px]/5 text-muted-foreground">
          The link may have been turned off by its owner.
        </div>
      </div>
      <Button nativeButton={false} render={<a href="/" />}>
        Start your own chat
      </Button>
    </div>
  );
}
