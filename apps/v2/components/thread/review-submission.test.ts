// @ts-expect-error Bun's types aren't included in the web app's tsconfig.
import { expect, test } from "bun:test";
import { dismissReceipt, reviewScope, sendOnce, submissionFor, subscribeToReviews } from "./review-submission";

test("a review reopened while sending gets the original receipt, never a second write", async () => {
  const member = { workspaceId: "north", userId: "sam" };
  const scope = reviewScope(member, "/thread/a", "item", "turn-a");
  let finish!: (id: string) => void;
  let writes = 0;
  const send = () => new Promise<string>((resolve) => { writes++; finish = resolve; });
  const pending = sendOnce(scope, send);
  await Promise.resolve();
  dismissReceipt(scope);
  let observed: string | undefined;
  const unsubscribe = subscribeToReviews(() => { observed = submissionFor(scope)?.id; });
  const reopened = sendOnce(scope, send);
  expect(reopened).toBe(pending);
  expect(writes).toBe(1);
  finish("receipt1");
  expect(await reopened).toBe("receipt1");
  expect(observed).toBe("receipt1");
  unsubscribe();
  expect(await sendOnce(scope, send)).toBe("receipt1");
  expect(writes).toBe(1);
  for (const key of [reviewScope({ ...member, userId: "pat" }, "/thread/a", "item", "turn-a"),
    reviewScope({ ...member, workspaceId: "south" }, "/thread/a", "item", "turn-a"),
    reviewScope(member, "/thread/b", "item", "turn-a"), reviewScope(member, "/thread/a", "another", "turn-a")]) {
    expect(submissionFor(key)).toBeUndefined();
  }
  dismissReceipt(scope);
  expect(submissionFor(scope)).toBeUndefined();
});

test("a rejected send releases the retry", async () => {
  await expect(sendOnce("failed", async () => { throw new Error("refused"); })).rejects.toThrow("refused");
  expect(submissionFor("failed")).toBeUndefined();
  expect(await sendOnce("failed", async () => "ok")).toBe("ok");
  dismissReceipt("failed");
});

test("a second message for the same part creates its own request, but reopening the first does not", async () => {
  const member = { workspaceId: "east", userId: "lee" };
  const from = (message: string) => reviewScope(member, "/thread/b", "same-part", message);
  const saved: string[] = [];
  const send = (message: string, site: string) => sendOnce(from(message), async () => {
    saved.push(site);
    return `order-${saved.length}`;
  });
  expect(await send("first", "two for A")).toBe("order-1");
  expect(await send("second", "three for B")).toBe("order-2");
  expect(await send("first", "two for A")).toBe("order-1");
  expect(saved).toEqual(["two for A", "three for B"]);
  dismissReceipt(from("first"));
  dismissReceipt(from("second"));
});
