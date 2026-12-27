// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

import { useToasts } from "./toasts";

/* The tray's uploads from pick to send. The hook runs in a real React root,
   so leaving the page is a real unmount. Convex, the network and image
   decoding are stood in for, and only while this file's tests run. */

let active = false;
let uploadUrl: () => Promise<string>;
let readDocument: () => Promise<unknown>;
let openImage: () => Promise<unknown>;
const convex = await import("convex/react");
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
let toasts: string[];
let leave: () => void;
function Composer({ onRender }: { onRender: (tray: Tray, toasts: string[]) => void }) {
  onRender(useAttachments(), useToasts().map((toast) => toast.message));
  return null;
}
function openComposer() {
  const root = createRoot(inert(1, { ownerDocument: page, tagName: "DIV" }) as never);
  leave = () => act(() => root.unmount());
  act(() =>
    root.render(
      <Composer
        onRender={(nextTray, nextToasts) => {
          tray = nextTray;
          toasts = nextToasts;
        }}
      />,
    ),
  );
}

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 1))));
const attach = async (...files: File[]) => {
  act(() => tray.addFiles(files));
  await settle();
};
const chip = (name: string) => tray.drafts.find((draft) => draft.name === name);
const note = (name: string) => new File(["compressor log"], name, { type: "text/plain" });
const pdf = new File(["%PDF"], "manual.pdf", { type: "application/pdf" });
const photo = new File(["pixels"], "plate.png", { type: "image/png" });
const opens = (url: string) => fetch(url).then((response) => response.ok, () => false);

beforeEach(() => {
  UploadRequest.sent = {};
  uploadUrl = async () => "https://upload.test/file";
  readDocument = async () => ({ kind: "text", text: "# Manual" });
  openImage = async () => ({ width: 1, height: 1, close() {} });
  openComposer();
});
afterEach(() => leave());

describe("taking a file out of the tray", () => {
  test("stops its upload and leaves the others alone", async () => {
    await attach(note("one.txt"), note("two.txt"));
    act(() => tray.remove(chip("one.txt")!.id));
    expect(UploadRequest.sent["one.txt"].state).toBe("stopped");
    expect(UploadRequest.sent["two.txt"].state).toBe("open");

    const sending = tray.resolve();
    UploadRequest.sent["two.txt"].answer(200, { storageId: "s2" });
    expect((await sending).map((file) => file.storageId)).toEqual(["s2"]);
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

  test("while it is being read, lets a waiting send go without it", async () => {
    readDocument = () => new Promise(() => {});
    await attach(pdf);
    await act(async () => UploadRequest.sent["manual.pdf"].answer(200, { storageId: "s1" }));
    expect(chip("manual.pdf")?.status).toBe("reading");
    const sending = tray.resolve();
    act(() => tray.remove(chip("manual.pdf")!.id));
    expect(await sending).toEqual([]);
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
    leave();
    expect(await opens(preview)).toBe(false);
    UploadRequest.sent["one.txt"].answer(200, { storageId: "s2" });
    UploadRequest.sent["plate.png"].answer(200, { storageId: "s1" });
    expect((await sending).map((file) => file.storageId)).toEqual(["s1", "s2"]);
  });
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

  test("holds a send that was waiting for it, and says so", async () => {
    await attach(note("one.txt"), note("two.txt"));
    const sending = tray.resolve().then(() => "sent", () => "held");
    await act(async () => {
      UploadRequest.sent["one.txt"].answer(200, { storageId: "s1" });
      UploadRequest.sent["two.txt"].answer(500);
    });
    expect(await sending).toBe("held");
    await settle();
    expect(tray.drafts.map((draft) => draft.status)).toEqual(["ready", "error"]);
    expect(toasts).toContain("That didn't send. A file didn't upload.");
  });
});
