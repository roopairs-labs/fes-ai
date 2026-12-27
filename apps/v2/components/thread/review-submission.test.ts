// @ts-expect-error Bun's types aren't included in the web app's tsconfig.
import { expect, test } from "bun:test";
import { dismissReceipt, reviewScope, sendOnce, submissionFor, subscribeToReviews } from "./review-submission";

test("a review reopened while sending gets the original receipt, never a second write", async () => {
  const member = { workspaceId: "north", userId: "sam" };
  const scope = reviewScope(member, "/thread/a", "item", "turn-a");
  let finish!: (id: string) => void;
  let writes = 0;
  let started!: () => void;
  const dispatched = new Promise<void>((resolve) => { started = resolve; });
  const send = () => new Promise<string>((resolve) => { writes++; finish = resolve; started(); });
  const pending = sendOnce(scope, send);
  await dispatched;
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

test("another form for the same product gets its own answer, never the first one's receipt", async () => {
  const scope = "two cards";
  const refuse = async () => { throw new Error("different details"); };
  let finish!: (id: string) => void;
  const first = sendOnce(scope, () => new Promise((resolve) => { finish = resolve; }), { form: "a" });
  expect(sendOnce(scope, refuse, { form: "a" })).toBe(first);
  await expect(sendOnce(scope, refuse, { form: "b" })).rejects.toThrow("different details");
  expect(submissionFor(scope)?.id).toBeUndefined();
  finish("order-1");
  expect(await first).toBe("order-1");
  await expect(sendOnce(scope, refuse, { form: "b" })).rejects.toThrow("different details");
  expect(submissionFor(scope)?.id).toBe("order-1");
  dismissReceipt(scope);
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

test("losing the acknowledgement or clearing the receipt does not change a saved request's key", async () => {
  const member = { workspaceId: "north", userId: "sam" };
  const scope = reviewScope(member, "/thread/a", "part", "turn");
  const saved = new Map<string, string>();
  const submit = async (key: string) => {
    expect(key).toMatch(/^[a-zA-Z0-9_-]{8,72}$/);
    if (!saved.has(key)) saved.set(key, `order-${saved.size + 1}`);
    return saved.get(key)!;
  };
  await expect(sendOnce(scope, async (key) => {
    await submit(key);
    throw new Error("lost acknowledgement");
  })).rejects.toThrow("lost acknowledgement");
  expect(await sendOnce(scope, submit)).toBe("order-1");
  dismissReceipt(scope);
  expect(await sendOnce(scope, submit)).toBe("order-1");
  dismissReceipt(scope);
  for (const other of [
    reviewScope(member, "/thread/a", "part", "next"),
    reviewScope(member, "/thread/a", "other", "turn"),
    reviewScope({ ...member, userId: "lee" }, "/thread/a", "part", "turn"),
    reviewScope({ ...member, workspaceId: "east" }, "/thread/a", "part", "turn"),
  ]) {
    await sendOnce(other, submit);
    dismissReceipt(other);
  }
  expect(saved.size).toBe(5);
});

test("the same retailer item uses one approval across alternate product links", async () => {
  const member = { workspaceId: "north", userId: "sam" };
  const scope = (url: string) => reviewScope(member, "/thread/a", url, "message");
  const key = async (url: string) => {
    const id = await sendOnce(scope(url), async (value) => value);
    dismissReceipt(scope(url));
    return id;
  };
  for (const [a, b] of [
    ["www.homedepot.com/p/Drill/123456789", "https://homedepot.com/p/123456789"],
    ["www.lowes.com/pd/Drill/123456789", "https://lowes.com/pd/123456789"],
    ["www.grainger.com/product/Motor-4M206", "https://grainger.com/product/4m206"],
    ["www.amazon.com/gp/product/b07zpkbl9v", "https://amazon.com/dp/B07ZPKBL9V"],
  ]) expect(await key(a)).toBe(await key(b));
  expect(await key("www.lowes.com/pd/123456789")).not.toBe(await key("www.homedepot.com/p/123456789"));
  expect(await key("www.lowes.com/pd/123456789")).not.toBe(await key("www.lowes.com/pd/123456780"));
});
