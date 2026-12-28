import Image from "@tiptap/extension-image";
import { mergeAttributes } from "@tiptap/react";

import { firstPartyImageOrigins, imageDecision } from "@/lib/image-safety";

/* Documents are model-written markdown, and an <img> loads the moment it
   renders. Images from our own origins render as usual; any other image
   renders as an "Image from host" placeholder that loads nothing
   (lib/image-safety.ts). The node keeps its src, and the placeholder carries
   src, alt and title as data attributes, so the markdown round-trips
   unchanged, through copy and paste too. */

const IMAGE_ORIGINS = firstPartyImageOrigins();
const STORAGE_ID_WITH_COLON = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:$/i;

type ImageAttrs = { src?: string | null; alt?: string | null; title?: string | null };
type Element = { hasAttribute(name: string): boolean; getAttribute(name: string): string | null };

/** The placeholder for a blocked image, or null when the image may load. The
 *  tooltip shows the address only for a web URL; pasting reads the data-*
 *  attributes, never the tooltip. */
export function blockedImageSpec(
  attrs: ImageAttrs,
  allowedOrigins: readonly string[] = IMAGE_ORIGINS,
): [string, Record<string, string>, string] | null {
  const decision = imageDecision(attrs.src, allowedOrigins);
  if (decision.allowed) return null;
  const data: Record<string, string> = {
    "data-blocked-image": "",
    class: "text-muted-foreground",
  };
  if (decision.href) data.title = decision.href;
  for (const name of ["src", "alt", "title"] as const) {
    const value = attrs[name];
    if (value) data[`data-${name}`] = value;
  }
  return ["span", data, decision.label];
}

/** An image attribute read back from pasted HTML: a real <img>, or our
 *  placeholder span. */
export function readImageAttr(element: Element, name: "src" | "alt" | "title"): string | null {
  return element.hasAttribute("data-blocked-image")
    ? element.getAttribute(`data-${name}`)
    : element.getAttribute(name);
}

export function renderedDocumentImageSrc(
  src: string,
  allowedOrigins: readonly string[] = IMAGE_ORIGINS,
): string {
  const storage = allowedOrigins.find((origin) => origin.endsWith("/api/storage/") && src.startsWith(origin));
  return storage && STORAGE_ID_WITH_COLON.test(src.slice(storage.length)) ? src.slice(0, -1) : src;
}

export const GatedImage = Image.extend({
  addAttributes() {
    const parent: Record<string, object> = this.parent?.() ?? {};
    const read = (name: "src" | "alt" | "title") => ({
      ...parent[name],
      parseHTML: (element: HTMLElement) => readImageAttr(element, name),
    });
    return { ...parent, src: read("src"), alt: read("alt"), title: read("title") };
  },
  parseHTML() {
    return [...(this.parent?.() ?? []), { tag: "span[data-blocked-image][data-src]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const src = (node.attrs as ImageAttrs).src;
    return (
      blockedImageSpec(node.attrs as ImageAttrs) ?? [
        "img",
        mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, src ? { src: renderedDocumentImageSrc(src) } : {}),
      ]
    );
  },
});
