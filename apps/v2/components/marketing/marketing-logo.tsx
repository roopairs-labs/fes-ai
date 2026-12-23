import { FesLogo } from "@/components/fes-logo";

export function MarketingLogo({
  size = 36,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return <FesLogo size={size} className={className} />;
}
