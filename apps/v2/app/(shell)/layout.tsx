import { AppShell } from "@/components/app-shell";
import { ThreadsProvider } from "@/lib/threads";

/* The persistent app frame for / and /settings. Living in a shared layout
   means navigation between the two never remounts the shell — both faces
   stay in the DOM and the page slide animates between them. ThreadsProvider
   holds the one paginated sidebar subscription every piece of it shares. */
export default function ShellLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <ThreadsProvider>
      <AppShell>{children}</AppShell>
    </ThreadsProvider>
  );
}
