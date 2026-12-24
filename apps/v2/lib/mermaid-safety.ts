/* Keeps model-written Mermaid diagrams from loading outside images.

   Mermaid renders in the page itself, and three paths would fetch on render
   with no click: an image shape (`A@{ img: "https://..." }`, which Mermaid
   loads with `new Image()` while laying out), raw HTML in a label (strict
   mode still lets `<img src>` through its sanitizer) and CSS `url(...)` in a
   style line. So:
   1. mermaidSourceIsSafe refuses, before Mermaid sees it, a diagram with an
      image shape from another origin (lib/image-safety.ts decides), any
      fetching tag or attribute, or any CSS url()/@import. A refused diagram
      shows its source as text, like one that fails to parse.
   2. MERMAID_SANITIZE is Mermaid's label sanitizer config, forbidding the
      same tags and attributes, and is locked against `%%{init}%%`.
   3. sanitizeMermaidSvg strips foreign <image> elements and non-fragment
      url() from the finished SVG before it is put in the page. */

import { imageDecision } from "./image-safety";

const FETCHING_TAGS = [
  "img",
  "image",
  "picture",
  "source",
  "video",
  "audio",
  "track",
  "iframe",
  "frame",
  "object",
  "embed",
  "link",
  "use",
  "feimage",
  "script",
  "style",
  "meta",
  "base",
];
const FETCHING_ATTRS = ["src", "srcset", "href", "xlink:href", "background", "poster", "style"];

const TAG_PATTERN = new RegExp(`<\\s*/?\\s*(?:${FETCHING_TAGS.join("|")})\\b`, "i");
const ATTR_PATTERN = new RegExp(`\\b(?:${FETCHING_ATTRS.join("|").replace(":", "\\:")})\\s*=`, "i");
const CSS_PATTERN = /url\s*\(|@import|image-set\s*\(/i;
/** `img:` keys in shape data, quoted or not. */
const IMG_KEY = /(["']?)img\1\s*:\s*/gi;

/** The value after an `img:` key, if it is a plain scalar we can judge. A
 *  double-quoted value with escapes (`"\u0068ttps..."`) or a YAML block is
 *  not: what Mermaid decodes would differ from what we checked. */
function scalarAt(code: string, start: number): string | null {
  const rest = code.slice(start);
  const quoted = /^(["'])([^"'\\\n]*)\1/.exec(rest);
  if (quoted) return quoted[2];
  if (/^["'|>]/.test(rest)) return null;
  const bare = /^[^\s,}"'\\]+/.exec(rest);
  return bare ? bare[0] : null;
}

/** Whether a Mermaid source may be rendered at all. */
export function mermaidSourceIsSafe(code: string, allowedOrigins: readonly string[]): boolean {
  if (TAG_PATTERN.test(code) || ATTR_PATTERN.test(code) || CSS_PATTERN.test(code)) return false;
  for (const match of code.matchAll(IMG_KEY)) {
    const value = scalarAt(code, match.index + match[0].length);
    if (value === null || !imageDecision(value, allowedOrigins).allowed) return false;
  }
  return true;
}

/** Mermaid's label sanitizer config (DOMPurify). */
export const MERMAID_SANITIZE = {
  FORBID_TAGS: FETCHING_TAGS,
  FORBID_ATTR: FETCHING_ATTRS,
};

/** Mermaid's default secure keys plus the sanitizer config, so a diagram's
 *  `%%{init}%%` directive can't loosen it. */
export const MERMAID_SECURE_KEYS = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "dompurifyConfig",
];

/** Second layer on the finished SVG: drop <image> elements whose href isn't
 *  ours and neutralise any url() that isn't a same-document #fragment. */
export function sanitizeMermaidSvg(svg: string, allowedOrigins: readonly string[]): string {
  return svg
    .replace(/<image\b[^>]*?(?:\/>|>[\s\S]*?<\/image\s*>|>)/gi, (tag) => {
      const href = /\b(?:xlink:)?href\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2];
      return href !== undefined && imageDecision(href, allowedOrigins).allowed ? tag : "";
    })
    .replace(/url\s*\(\s*(["']?)(?!#)[^)]*\)/gi, "none");
}
