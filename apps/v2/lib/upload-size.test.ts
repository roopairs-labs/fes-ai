// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import {
  dataUrlBytes,
  inlineImagesRejection,
  MAX_INLINE_IMAGE_BYTES,
  MAX_INLINE_IMAGES_TOTAL_BYTES,
  MAX_UPLOAD_BYTES,
  uploadTooLargeMessage,
} from "@whirl/backend/convex/uploads/limits";

import {
  attachmentRejectionReason,
  prepareAttachment,
  prepareDirectAttachment,
  uploadFailureMessage,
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
