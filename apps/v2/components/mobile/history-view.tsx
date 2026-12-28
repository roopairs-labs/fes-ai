"use client";

import { useState } from "react";
import { IconPencilPlus, IconSearch } from "@tabler/icons-react";
import { useConvexAuth } from "convex/react";

import { Button } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";
import { SearchModal } from "@/components/search-modal";
import { ThreadList } from "@/components/thread-list";
import { UserButton } from "@/components/user-button";
import { useFolders } from "@/lib/folders";
import { useThreadPaging, useThreads } from "@/lib/threads";
import { useView } from "@/lib/view";

/* The rail, as a page.
 *
 * Taking the drawer away on phones took the thread list, the palette and the
 * account row with it, so this puts all three back where a thumb can reach
 * them: the History tab. It is the same ThreadList, SearchModal and
 * UserButton the desktop rail builds itself out of — nothing here is a
 * second copy of anything, only a different arrangement of it.
 *
 * Rendered at any width (it rides the shell's away face like settings and
 * the store do), so a deep link to /history on a desktop gets a real page
 * rather than a broken one. Nothing routes there from a desktop, because
 * the rail is already showing this. */
export function HistoryView() {
  const { openHome } = useView();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const signedOut = !isLoading && !isAuthenticated;
  const [searchOpen, setSearchOpen] = useState(false);
  const threads = useThreads(isAuthenticated);
  const { exhausted } = useThreadPaging(isAuthenticated);
  const folders = useFolders(isAuthenticated);
  const empty = exhausted && threads?.length === 0 && folders?.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pt-[max(1rem,env(safe-area-inset-top))]">
      <header className="mb-2 flex shrink-0 items-center gap-1 px-1.5">
        <h1 className="mr-auto text-xl font-semibold tracking-tight">History</h1>
        <SearchModal
          open={searchOpen}
          onOpenChange={setSearchOpen}
          trigger={
            <DialogTrigger
              render={
                <button
                  type="button"
                  aria-label="Search chats"
                  className="flex size-10 cursor-pointer items-center justify-center rounded-full text-foreground-soft transition-[background-color,scale] duration-150 active:scale-[0.94] active:bg-accent-pressed"
                >
                  <IconSearch size={20} stroke={2} />
                </button>
              }
            />
          }
        />
        <button
          type="button"
          aria-label="New chat"
          onClick={openHome}
          className="flex size-10 cursor-pointer items-center justify-center rounded-full text-foreground-soft transition-[background-color,scale] duration-150 active:scale-[0.94] active:bg-accent-pressed"
        >
          <IconPencilPlus size={20} stroke={2} />
        </button>
      </header>
      {/* Claims the middle whatever is in it. ThreadList renders nothing at
          all when signed out, and without a column of its own to fill, the
          account row below would ride up under the header.

          Opening a chat leaves this page for the chat tab, so the list's own
          onNavigate has nothing to close — the route change is the
          navigation. */}
      <div className="flex min-h-0 flex-1 flex-col">
        {signedOut ? (
          <p className="mt-10 px-1.5 text-center text-[13.5px]/5 text-muted-foreground">
            Your chats show up here once you&rsquo;re signed in.
          </p>
        ) : empty ? (
          <div className="mt-10 flex flex-col items-center gap-3 px-1.5 text-center">
            <p className="text-[13.5px]/5 text-muted-foreground">
              No chats yet. Ask about any equipment to start one.
            </p>
            <Button onClick={openHome}>New chat</Button>
          </div>
        ) : (
          <ThreadList />
        )}
      </div>
      {/* The rail has this one too, wherever there is a rail. */}
      <div className="shrink-0 md:hidden">
        <UserButton />
      </div>
    </div>
  );
}
