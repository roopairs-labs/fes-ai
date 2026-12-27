// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { AttachmentDraft } from "@/lib/use-attachments";
import { ComposerAttachments } from "./composer-attachments";

const photo: AttachmentDraft = {
  id: "a1",
  name: "plate.png",
  size: 4,
  type: "image/png",
  status: "ready",
  progress: 1,
  previewUrl: "blob:plate",
};
const manual: AttachmentDraft = { ...photo, name: "manual.pdf", type: "application/pdf", previewUrl: undefined };

/** The reasons on screen, without hovering anything; a screen reader says them too. */
const reasons = (draft: AttachmentDraft, rejection: string | null = null) =>
  renderToStaticMarkup(
    <ComposerAttachments drafts={[draft]} rejectionFor={() => rejection} onRemove={() => {}} />,
  ).match(/(?<=role="alert"[^>]*>)[^<]*/g);

test.each([["a photo", photo], ["a document", manual]])(
  "%s that can't be sent says why, in the tray",
  (_kind: string, draft: AttachmentDraft) => {
    const failed: AttachmentDraft = { ...draft, status: "error", error: "Too many uploads in the last hour." };
    expect(reasons(failed)).toEqual(["Too many uploads in the last hour."]);
    expect(reasons(draft, "Fast only reads text.")).toEqual(["Fast only reads text."]);
    expect(reasons(draft)).toBeNull();
  },
);
