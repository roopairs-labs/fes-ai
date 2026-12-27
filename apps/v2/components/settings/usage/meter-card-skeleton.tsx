import { Skeleton } from "@/components/ui/skeleton";
import { SettingsCard } from "../settings-rows";

/* The bones of a usage card: a title, a meter and the line under it. */
export function MeterCardSkeleton() {
  return (
    <SettingsCard>
      <div className="p-4">
        <div className="flex items-center justify-between">
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3 w-10" />
        </div>
        <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
        <div className="mt-2 flex items-center justify-between">
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="h-2.5 w-12" />
        </div>
      </div>
    </SettingsCard>
  );
}
