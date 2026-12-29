import { connectedAppFor } from "./config";
import type { SignedOutApp } from "./heldReply";

/* Some apps end every saved sign-in for good, for example when their admins
   turn access off and on again. Their entry in FES_CONNECTED_APPS can ask for a
   check, so FES AI finds that out before it asks the model, and not halfway
   through a reply. */

/** The longest a reply waits for these apps to answer. */
export const SIGN_IN_CHECK_MS = 1_500;

export type RefusedApp = SignedOutApp & {
  /** The person named or tagged it in this message. */
  askedNow: boolean;
};

type TurnServer = { id: string; name: string; url: string; askedNow: boolean };

export const checksSignIn = (url: string): boolean => connectedAppFor(url)?.checkSignIn === true;

/** The apps that refuse the person's sign-in. An app that is slow, down, or
 *  fails in any other way isn't one of them, and the reply goes on. */
export async function findRefusedSignIns(
  servers: readonly TurnServer[],
  refusesSignIn: (serverId: string) => Promise<boolean>,
): Promise<RefusedApp[]> {
  const toCheck = servers.filter(({ url }) => checksSignIn(url));
  if (toCheck.length === 0) return [];
  const refused: RefusedApp[] = [];
  const answers = toCheck.map(async ({ id, name, askedNow }) => {
    if (await refusesSignIn(id).catch(() => false)) refused.push({ serverId: id, name, askedNow });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SIGN_IN_CHECK_MS);
  });
  await Promise.race([Promise.all(answers), outOfTime]);
  clearTimeout(timer);
  return [...refused];
}
