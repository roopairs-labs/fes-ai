// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import {
  dataUrlBytes,
  inlineImagesRejection,
  isInlineImageDataUrl,
  LOCKED_IMAGE_TYPE_MESSAGE,
  MAX_INLINE_IMAGE_BYTES,
  MAX_INLINE_IMAGES_TOTAL_BYTES,
  MAX_UPLOAD_BYTES,
  uploadTooLargeMessage,
} from "@whirl/backend/convex/uploads/limits";

import {
  attachmentRejectionReason,
  directAttachmentRejection,
  LOCKED_IMAGES_ONLY_MESSAGE,
  lockedSendImages,
  prepareAttachment,
  prepareDirectAttachment,
  uploadFailureMessage,
  type AttachmentUpload,
} from "./attachments";
import type { ComposerModel } from "./models";

const MB = 1024 * 1024;
const model = { key: "m", name: "Model", vision: true, files: true } as unknown as ComposerModel;

describe("upload size limit (shared with the upload route)", () => {
  test("the client limit is the server's 20 MiB", () => {
    expect(MAX_UPLOAD_BYTES).toBe(20 * MB);
  });

  test("message names the file size and the limit, rounding up", () => {
    expect(uploadTooLargeMessage(23 * MB)).toBe("This file is 23 MB. The limit is 20 MB.");
    expect(uploadTooLargeMessage(MAX_UPLOAD_BYTES + 1)).toBe("This file is 20.1 MB. The limit is 20 MB.");
  });

  test("an uncompressible image over the limit is flagged on the chip; a compressible one is not", () => {
    const gif = { name: "big.gif", type: "image/gif", size: 23 * MB };
    expect(attachmentRejectionReason(gif, model, false)).toBe("This file is 23 MB. The limit is 20 MB.");
    const jpeg = { name: "photo.jpg", type: "image/jpeg", size: 23 * MB };
    expect(attachmentRejectionReason(jpeg, model, false)).toBeNull();
    const smallGif = { name: "ok.gif", type: "image/gif", size: 2 * MB };
    expect(attachmentRejectionReason(smallGif, model, false)).toBeNull();
  });

  test("an oversized file is refused before any upload URL is requested", async () => {
    let asked = 0;
    const file = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "big.gif", { type: "image/gif" });
    const error = await prepareAttachment({
      file,
      getUploadUrl: async () => {
        asked += 1;
        return "https://upload.test";
      },
      convertDocument: async () => ({ kind: "skipped", reason: "n/a" }) as never,
    }).catch((caught: Error) => caught.message);
    expect(error).toBe("This file is 20.1 MB. The limit is 20 MB.");
    expect(asked).toBe(0);
  });

  test("a 413 from the upload route reads the same as the client check", () => {
    expect(uploadFailureMessage(413, 23 * MB)).toBe("This file is 23 MB. The limit is 20 MB.");
    expect(uploadFailureMessage(500, 23 * MB)).toBe("Upload failed (500)");
  });
});

describe("inline images in a locked chat (shared with lockedInference.ts)", () => {
  const dataUrl = (bytes: number) => `data:image/gif;base64,${Buffer.alloc(bytes).toString("base64")}`;

  test("caps: 10 MiB per image, 12 MiB per turn", () => {
    expect(MAX_INLINE_IMAGE_BYTES).toBe(10 * MB);
    expect(MAX_INLINE_IMAGES_TOTAL_BYTES).toBe(12 * MB);
  });

  test("decoded size is read from the base64 length, padding included", () => {
    for (const bytes of [0, 1, 2, 3, 1000, 1001]) expect(dataUrlBytes(dataUrl(bytes))).toBe(bytes);
  });

  test("one image over the cap, or several over the total, are refused with the reason", () => {
    expect(inlineImagesRejection([dataUrl(MAX_INLINE_IMAGE_BYTES)])).toBeNull();
    expect(inlineImagesRejection([dataUrl(MAX_INLINE_IMAGE_BYTES + 1)])).toBe(
      "This image is 10.1 MB. A locked chat sends images up to 10 MB each.",
    );
    expect(inlineImagesRejection([dataUrl(6 * MB), dataUrl(6 * MB)])).toBeNull();
    expect(inlineImagesRejection([dataUrl(6 * MB), dataUrl(6 * MB + 1)])).toBe(
      "These images add up to 12.1 MB. A locked chat sends up to 12 MB of images at once.",
    );
    expect(inlineImagesRejection([42])).toMatch(/can't be read/);
  });

  test("a GIF over the inline cap is refused when attached to a locked chat", async () => {
    const file = new File([new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1)], "big.gif", { type: "image/gif" });
    const error = await prepareDirectAttachment(file).catch((caught: Error) => caught.message);
    expect(error).toBe("This image is 10.1 MB. A locked chat sends images up to 10 MB each.");
  });
});

describe("a locked chat takes images only, and says so", () => {
  test("the shared wording", () => {
    expect(LOCKED_IMAGES_ONLY_MESSAGE).toBe("Locked chats can only include images. Remove the file to send.");
  });

  test("text files and documents are refused on the chip; PNG, JPEG, WebP and GIF are not", () => {
    expect(directAttachmentRejection("text/plain", "notes.txt")).toBe(LOCKED_IMAGES_ONLY_MESSAGE);
    expect(directAttachmentRejection("text/markdown", "pasted-text.md")).toBe(LOCKED_IMAGES_ONLY_MESSAGE);
    expect(directAttachmentRejection("application/pdf", "manual.pdf")).toBe(LOCKED_IMAGES_ONLY_MESSAGE);
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
      expect(directAttachmentRejection(type, "photo")).toBeNull();
    }
    expect(directAttachmentRejection("image/svg+xml", "logo.svg")).toBe(LOCKED_IMAGE_TYPE_MESSAGE);
  });

  test("attaching a text file to a locked chat throws the same message", async () => {
    const file = new File(["compressor log"], "notes.txt", { type: "text/plain" });
    const error = await prepareDirectAttachment(file).catch((caught: Error) => caught.message);
    expect(error).toBe(LOCKED_IMAGES_ONLY_MESSAGE);
  });

  test("an attached PNG becomes a data URL the server's strict check accepts", async () => {
    // Bun has no FileReader: a stand-in that reads the way browsers do.
    const g = globalThis as { FileReader?: unknown };
    const real = g.FileReader;
    g.FileReader = class {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(blob: Blob) {
        void blob.arrayBuffer().then((bytes) => {
          this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
          this.onload?.();
        });
      }
    };
    try {
      const file = new File([new Uint8Array([137, 80, 78, 71])], "part.png", { type: "image/png" });
      const upload = await prepareDirectAttachment(file);
      expect(upload.dataUrl).toBe("data:image/png;base64,iVBORw==");
      expect(isInlineImageDataUrl(upload.dataUrl ?? "")).toBe(true);
    } finally {
      g.FileReader = real;
    }
  });

  test("a send with anything but images is refused, never sent without the file", () => {
    const image = { id: "1", name: "a.png", size: 4, type: "image/png", storageId: "", dataUrl: "data:image/png;base64,AAAA" };
    const text = { id: "2", name: "notes.txt", size: 4, type: "text/plain", storageId: "", text: "log" };
    expect(lockedSendImages([image] as AttachmentUpload[])).toEqual([image.dataUrl]);
    expect(lockedSendImages([])).toEqual([]);
    expect(() => lockedSendImages([image, text] as AttachmentUpload[])).toThrow(LOCKED_IMAGES_ONLY_MESSAGE);
  });
});

describe("inline image data URLs are checked strictly", () => {
  test.each([
    ["data:image/png;base64,AAAA", true],
    ["data:image/jpeg;base64,AAA=", true],
    ["data:image/webp;base64,AA==", true],
    ["data:image/gif;base64,+/+/", true],
    ["data:image/png;base64,", false],
    ["data:image/png;base64,AAA", false],
    ["data:image/png;base64,AA@A", false],
    ["data:image/png;base64,A===", false],
    ["data:image/png;base64,AA==AAAA", false],
    ["data:image/svg+xml;base64,AAAA", false],
    ["data:image/png,AAAA", false],
    ["DATA:image/png;base64,AAAA", false],
    ["https://example.com/a.png", false],
  ])("%s -> %p", (url: string, ok: boolean) => {
    expect(isInlineImageDataUrl(url)).toBe(ok);
  });

  test("a 16 MB body checks quickly and without a stack error", () => {
    const url = `data:image/png;base64,${"A".repeat(16 * MB)}`;
    expect(isInlineImageDataUrl(url)).toBe(true);
    expect(isInlineImageDataUrl(`${url.slice(0, -1)}!`)).toBe(false);
  });
});
