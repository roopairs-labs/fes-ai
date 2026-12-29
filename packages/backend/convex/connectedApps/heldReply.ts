/* A reply that waits until the person has signed in to an app again. No model
   was asked for it. Like the other reasons a reply can't start, it is saved as
   the reply's content. No imports, because the web app reads it here too. */

export type SignedOutApp = { serverId: string; name: string };

const HELD_REPLY_PREFIX = "__SIGN_IN_FIRST__:";

export const heldReplyContent = (apps: SignedOutApp[]): string =>
  HELD_REPLY_PREFIX + JSON.stringify(apps.map(({ serverId, name }) => ({ serverId, name })));

/** The apps a reply waits for, or null when it isn't waiting for any. */
export function readHeldReply(content: string): SignedOutApp[] | null {
  if (!content.startsWith(HELD_REPLY_PREFIX)) return null;
  try {
    return JSON.parse(content.slice(HELD_REPLY_PREFIX.length)) as SignedOutApp[];
  } catch {
    return null;
  }
}
