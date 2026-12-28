"use client";

import { useEffect, useState } from "react";

/* A reply that has ended still has words to show (lib/use-typewriter.ts), and
   its buttons come in after them. A view that stopped following right at the
   end left the last line behind the message box. The view waits until the
   reply has held its size for this many frames, half a second or less. A busy
   device draws fewer frames, so it gets the longer wait it needs. */
const SETTLED_FRAMES = 30;

/** Whether the view should keep up with the end of the chat: while a reply is
 *  being written, and until its last words and its buttons are on screen. */
export function useFollowsReply(generating: boolean, viewport: HTMLElement | null): boolean {
  const [following, setFollowing] = useState(generating);
  if (generating && !following) setFollowing(true);

  useEffect(() => {
    if (generating || !following) return;
    let still = 0;
    let frame = requestAnimationFrame(function next() {
      still += 1;
      if (still >= SETTLED_FRAMES) setFollowing(false);
      else frame = requestAnimationFrame(next);
    });
    const sizes = new ResizeObserver(() => {
      still = 0;
    });
    const reply = [...(viewport?.querySelectorAll("[data-message-id]") ?? [])].at(-1);
    if (reply) sizes.observe(reply);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
    };
  }, [generating, following, viewport]);

  return generating || following;
}
