import { IconExternalLink } from "@tabler/icons-react";

/** A link to the page where a provider makes keys, in a new tab. */
export function KeyPageLink({
  keysPage,
  children,
}: {
  /** The address without "https://". */
  keysPage: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={`https://${keysPage}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 underline underline-offset-4 hover:text-foreground"
    >
      {children}
      <IconExternalLink size={12} className="shrink-0" />
    </a>
  );
}
