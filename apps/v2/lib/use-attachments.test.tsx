// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

import { dismissToast, useToasts, type Toast } from "./toasts";

/* The tray's uploads from pick to send. The hook runs in a real React root,
   so leaving the page is a real unmount. Convex, the network and image
   decoding are stood in for, and only while this file's tests run. */

let active = false;
let uploadUrl: () => Promise<string>;
let readDocument: () => Promise<unknown>;
let openImage: () => Promise<unknown>;
const convex = { ...(await import("convex/react")) };
const standIn = (ref: unknown) =>
  getFunctionName(ref as never) === "messages:generateAttachmentUploadUrl"
    ? () => uploadUrl()
    : () => readDocument();
mock.module("convex/react", () => ({
  ...convex,
  useMutation: (ref: unknown) => (active ? standIn(ref) : convex.useMutation(ref as never)),
  useAction: (ref: unknown) => (active ? standIn(ref) : convex.useAction(ref as never)),
}));
const { useAttachments } = await import("./use-attachments");

/** An upload request the test answers by hand, kept under its file's name. */
class UploadRequest {
  static sent: Record<string, UploadRequest> = {};
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  status = 0;
  responseText = "";
  state: "open" | "done" | "stopped" = "open";
  open() {}
  setRequestHeader() {}
  send(file: File) {
    UploadRequest.sent[file.name] = this;
  }
  abort() {
    if (this.state !== "open") return;
    this.state = "stopped";
    this.onabort?.();
  }
  answer(status: number, body: unknown = {}) {
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 });
    this.state = "done";
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
  drop() {
    this.state = "done";
    this.onerror?.();
  }
}

/** Reads a file the way a browser does, for a locked chat. */
class Reader {
  result = "";
  onload?: () => void;
  async readAsDataURL(file: File) {
    this.result = `data:${file.type};base64,${btoa(await file.text())}`;
    this.onload?.();
  }
}

/* React asks its container for little more than listeners as long as nothing
   is drawn into it, and the harness draws nothing. */
const inert = (nodeType: number, rest: object = {}) => ({
  nodeType,
  nodeName: "",
  addEventListener() {},
  removeEventListener() {},
  ...rest,
});
const page = inert(9) as Record<string, unknown>;
page.defaultView = { document: page, HTMLIFrameElement: class {} };

const globals = globalThis as Record<string, unknown>;
const STAND_INS = {
  window: page.defaultView,
  XMLHttpRequest: UploadRequest,
  FileReader: Reader,
  OffscreenCanvas: class {},
  createImageBitmap: () => openImage(),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(STAND_INS).map((key) => [key, globals[key]] as const);
beforeAll(() => {
  active = true;
  Object.assign(globals, STAND_INS);
});
afterAll(() => {
  active = false;
  for (const [key, value] of saved) globals[key] = value;
});

type Tray = ReturnType<typeof useAttachments>;
let tray: Tray;
let locked: boolean;
let toasts: Toast[];
let leave: () => void;
/** Shows the composer with one question, or on a page that asks nothing. */
let ask: (question?: string) => void;
function Composer({ owner, onRender }: { owner?: string; onRender: (tray: Tray, toasts: Toast[]) => void }) {
  onRender(useAttachments({ owner, direct: locked }), useToasts());
  return null;
}
function openComposer() {
  const root = createRoot(inert(1, { ownerDocument: page, tagName: "DIV" }) as never);
  const onRender = (nextTray: Tray, nextToasts: Toast[]) => {
    tray = nextTray;
    toasts = nextToasts;
  };
  leave = () => act(() => root.unmount());
  ask = (question) => act(() => root.render(<Composer owner={question} onRender={onRender} />));
  ask("q1");
}

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 1))));
const attach = async (...files: File[]) => {
  act(() => tray.addFiles(files));
  await settle();
};
/** Answers a file's upload, and sees through whatever follows from it. */
const answer = (name: string, status: number, body?: unknown) =>
  act(async () => UploadRequest.sent[name].answer(status, body));
const lands = (name: string, storageId: string) => answer(name, 200, { storageId });
const chip = (name: string) => tray.drafts.find((draft) => draft.name === name);
const inTray = () => tray.drafts.map((draft) => draft.name);
const said = () => toasts.map(({ message }) => message);
const outcome = (send: Promise<unknown>) => send.then(() => "sent", () => "held");
const ids = (files: { storageId: string }[]) => files.map((file) => file.storageId);
const note = (name: string) => new File(["compressor log"], name, { type: "text/plain" });
const pdf = new File(["%PDF"], "manual.pdf", { type: "application/pdf" });
const photo = new File(["pixels"], "plate.png", { type: "image/png" });
const opens = (url: string) => fetch(url).then((response) => response.ok, () => false);

beforeEach(() => {
  UploadRequest.sent = {};
  uploadUrl = async () => "https://upload.test/file";
  readDocument = async () => ({ kind: "text", text: "# Manual" });
  openImage = async () => ({ width: 1, height: 1, close() {} });
  locked = false;
  openComposer();
});
afterEach(() => {
  act(() => toasts.forEach(({ id }) => dismissToast(id)));
  leave();
});

describe("taking a file out of the tray", () => {
  test("stops its upload and leaves the others alone", async () => {
    await attach(note("one.txt"), note("two.txt"));
    act(() => tray.remove(chip("one.txt")!.id));
    expect(UploadRequest.sent["one.txt"].state).toBe("stopped");
    expect(UploadRequest.sent["two.txt"].state).toBe("open");

    const sending = tray.resolve();
    await lands("two.txt", "s2");
    expect(ids(await sending)).toEqual(["s2"]);
  });

  test("before its upload link arrives, sends nothing", async () => {
    let link: (url: string) => void = () => {};
    uploadUrl = () => new Promise((resolve) => (link = resolve));
    await attach(note("one.txt"));
    act(() => tray.remove(chip("one.txt")!.id));
    link("https://upload.test/file");
    await settle();
    expect(UploadRequest.sent).toEqual({});
  });

  test("before a photo is shrunk, asks for no upload link", async () => {
    let open: (image: unknown) => void = () => {};
    openImage = () => new Promise((resolve) => (open = resolve));
    let asked = 0;
    uploadUrl = async () => `https://upload.test/${(asked += 1)}`;
    await attach(photo);
    act(() => tray.remove(chip("plate.png")!.id));
    open({ width: 1, height: 1, close() {} });
    await settle();
    expect(asked).toBe(0);
  });

  test.each([
    ["is still being read", () => new Promise(() => {})],
    ["had landed", async () => ({ kind: "text", text: "# Manual" })],
  ])("calls off a send at once when the file %s", async (_case: string, read: () => Promise<unknown>) => {
    readDocument = read;
    await attach(pdf, note("one.txt"));
    await lands("manual.pdf", "s1");
    const sending = outcome(tray.resolve());
    await act(async () => tray.remove(chip("manual.pdf")!.id));
    expect(await sending).toBe("held");
    expect(said()).toEqual(["That didn't send. A file was taken out."]);

    const again = tray.resolve();
    await lands("one.txt", "s2");
    expect(ids(await again)).toEqual(["s2"]);
  });
});

describe("after Send", () => {
  test("a file still uploading goes with the message once it lands", async () => {
    await attach(note("one.txt"));
    const sending = tray.resolve();
    await lands("one.txt", "s1");
    expect(ids(await sending)).toEqual(["s1"]);
  });

  test("a file attached meanwhile waits for the next message", async () => {
    await attach(note("one.txt"));
    const sending = tray.resolve();
    await attach(note("two.txt"));
    await lands("one.txt", "s1");
    const sent = await sending;
    expect(ids(sent)).toEqual(["s1"]);
    act(() => tray.clear(sent));
    expect(inTray()).toEqual(["two.txt"]);
    expect(UploadRequest.sent["two.txt"].state).toBe("open");
  });
});

describe("leaving the page", () => {
  test("stops every upload and frees the previews", async () => {
    await attach(photo, note("one.txt"));
    const preview = chip("plate.png")!.previewUrl!;
    expect(await opens(preview)).toBe(true);
    leave();
    expect(UploadRequest.sent["plate.png"].state).toBe("stopped");
    expect(UploadRequest.sent["one.txt"].state).toBe("stopped");
    expect(await opens(preview)).toBe(false);
  });

  test("after Send, frees the previews but the message still gets its files", async () => {
    await attach(photo, note("one.txt"));
    const preview = chip("plate.png")!.previewUrl!;
    const sending = tray.resolve();
    await attach(note("late.txt"));
    leave();
    expect(await opens(preview)).toBe(false);
    expect(UploadRequest.sent["late.txt"].state).toBe("stopped");
    await lands("one.txt", "s2");
    await lands("plate.png", "s1");
    expect(ids(await sending)).toEqual(["s1", "s2"]);
  });

  test.each([
    ["before", () => leave(), () => {}],
    ["after", () => {}, () => leave()],
  ])("%s one of a message's files fails, stops the rest", async (_when: string, before: () => void, after: () => void) => {
    await attach(note("one.txt"), note("two.txt"));
    const sending = outcome(tray.resolve());
    before();
    await answer("two.txt", 500);
    expect(await sending).toBe("held");
    after();
    expect(UploadRequest.sent["one.txt"].state).toBe("stopped");
  });
});

describe("a look at a page that asks nothing", () => {
  test("leaves a question's files where they were", async () => {
    await attach(photo, note("one.txt"));
    await lands("plate.png", "s1");
    const preview = chip("plate.png")!.previewUrl!;
    ask();
    await lands("one.txt", "s2");
    ask("q1");
    expect(inTray()).toEqual(["plate.png", "one.txt"]);
    expect(await opens(preview)).toBe(true);
    expect(ids(await tray.resolve())).toEqual(["s1", "s2"]);
  });

  test("doesn't pass them on to the next question", async () => {
    await attach(photo);
    ask();
    ask("q2");
    expect(inTray()).toEqual([]);
    expect(UploadRequest.sent["plate.png"].state).toBe("stopped");
  });
});

describe("another question in the same composer", () => {
  test("starts with an empty tray, so nothing left behind can hold its answer", async () => {
    await attach(note("one.txt"), note("two.txt"));
    await answer("one.txt", 500);
    ask("q2");
    expect(inTray()).toEqual([]);
    expect(UploadRequest.sent["two.txt"].state).toBe("stopped");
    expect(await tray.resolve()).toEqual([]);
  });

  test("leaves an answer already on its way its files", async () => {
    await attach(note("one.txt"));
    const sending = tray.resolve();
    ask("q2");
    await lands("one.txt", "s1");
    expect(ids(await sending)).toEqual(["s1"]);
  });
});

test("a locked chat's file stays in the tab", async () => {
  leave();
  locked = true;
  openComposer();
  let asked = 0;
  uploadUrl = async () => `https://upload.test/${(asked += 1)}`;
  await attach(photo);
  expect(await tray.resolve()).toMatchObject([{ name: "plate.png", storageId: "", dataUrl: "data:image/png;base64,cGl4ZWxz" }]);
  expect(asked).toBe(0);
  expect(UploadRequest.sent).toEqual({});
});

describe("a file that doesn't upload", () => {
  const AGAIN = "Couldn't upload this file. Remove it and attach it again.";
  test.each([
    ["the server refuses it", "Too many uploads in the last hour. Try again later.", () => {
      uploadUrl = async () => {
        throw new ConvexError({ code: "UPLOAD_LIMIT", message: "Too many uploads in the last hour. Try again later." });
      };
    }],
    ["the server breaks", AGAIN, () => {
      uploadUrl = async () => {
        throw new Error("[CONVEX M(messages:generateAttachmentUploadUrl)] [Request ID: 1f] Server Error");
      };
    }],
    ["the upload answers 500", AGAIN, () => UploadRequest.sent["plate.png"]?.answer(500)],
    ["the connection drops", "Couldn't upload this file. Check your connection, then remove it and attach it again.", () => UploadRequest.sent["plate.png"]?.drop()],
    ["the image won't open", "Couldn't open this image. Save it as a JPEG or PNG and attach that instead.", () => {
      openImage = async () => {
        throw new DOMException("The source image could not be decoded.", "InvalidStateError");
      };
    }],
  ])("says what to do when %s", async (_case: string, sentence: string, fail: () => void) => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    fail();
    await attach(photo);
    await act(async () => fail());
    log.mockRestore();
    expect(chip("plate.png")).toMatchObject({ status: "error", error: sentence });
  });

  test("holds a waiting send at once, and the send after it is replaced gets everything", async () => {
    await attach(note("one.txt"), note("two.txt"));
    const sending = outcome(tray.resolve());
    await answer("two.txt", 500);
    expect(await sending).toBe("held");
    await settle();
    expect(said()).toEqual(["That didn't send. A file didn't upload."]);
    expect(chip("two.txt")?.status).toBe("error");

    act(() => tray.remove(chip("two.txt")!.id));
    await attach(note("two.txt"));
    const again = tray.resolve();
    await lands("one.txt", "s1");
    await lands("two.txt", "s2");
    expect(ids(await again)).toEqual(["s1", "s2"]);
  });

  test("still holds every send until it is taken out", async () => {
    await attach(note("one.txt"));
    await answer("one.txt", 500);
    const sending = outcome(tray.resolve());
    await settle();
    expect(await sending).toBe("held");
    act(() => tray.remove(chip("one.txt")!.id));
    expect(await tray.resolve()).toEqual([]);
  });
});
