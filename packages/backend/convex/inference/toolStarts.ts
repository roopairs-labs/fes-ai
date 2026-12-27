/**
 * Holds each tool until the reply has read its call. The AI SDK starts a step's
 * tools as soon as the model has finished the step, and some models send a call
 * in one piece. Without this, a quick tool answers before the reply has read that
 * it was called. Its loading state is then added after its answer, and stays
 * until the reply ends.
 */
export function createToolStarts() {
  const calls = new Map<string, { read: Promise<void>; markRead: () => void }>();

  const callOf = (id: string) => {
    const known = calls.get(id);
    if (known) return known;
    let markRead = () => {};
    const read = new Promise<void>((resolve) => {
      markRead = resolve;
    });
    const call = { read, markRead };
    calls.set(id, call);
    return call;
  };

  return {
    /** Settles once the reply has read this call. A stopped reply reads no more, so its tools don't start. */
    wait: (id: string) => callOf(id).read,
    /** The reply has read this call, and saved its loading state. */
    release: (id: string) => callOf(id).markRead(),
  };
}
