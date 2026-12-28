import { ConvexHttpClient } from "convex/browser";
import { api } from "@whirl/backend/convex/_generated/api";

import {
  buildThreadTranscript,
  type SharedThreadPayload,
} from "@/lib/thread-transcript";
import { isAccessError } from "@/lib/team-access";

/* The transcript for programs: plain markdown over HTTP, with no page around
   it. Nothing in the app links here any more, but people have this address in
   the commands the app used to offer. Served as text/plain so browsers display
   it instead of downloading. The share token stays the only gate, same as the
   pretty pages. */

export async function GET(
  request: Request,
  { params }: { params: Promise<{ shareId: string }> },
) {
  const { shareId } = await params;
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    return new Response("Transcript service is not configured.", {
      status: 500,
    });
  }

  let thread: SharedThreadPayload | null;
  try {
    const client = new ConvexHttpClient(convexUrl);
    thread = (await client.query(api.threads.getSharedThread, {
      shareId,
      sandboxedPreview: true,
    })) as SharedThreadPayload | null;
  } catch (error) {
    /* Invite only mode: shared chats are for team members, and this route
       has no session to show. Say so instead of a generic failure. */
    if (isAccessError(error) || /NOT_SIGNED_IN|Sign in to continue/.test(String((error as Error)?.message))) {
      return new Response("This chat is in the FES AI private beta. Sign in as a team member to read it.", {
        status: 403,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Couldn't load the transcript. Try again shortly.", {
      status: 502,
    });
  }

  if (!thread) {
    return new Response(
      "This conversation isn't available. The link may have been turned off by its owner.",
      { status: 404 },
    );
  }

  const origin = new URL(request.url).origin;
  return new Response(buildThreadTranscript(thread, { origin }), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      /* The pages say this in their head, and plain text has none. */
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
