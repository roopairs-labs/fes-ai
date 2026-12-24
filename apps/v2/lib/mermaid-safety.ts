/* Keeps model-written Mermaid diagrams from loading outside images.

   Mermaid renders in the page itself, and these paths would fetch during
   mermaid.render, before any output exists to scrub: an image shape
   (`A@{ img: "https://..." }`, loaded with `new Image()` during layout), raw
   HTML in a label (strict mode still lets `<img src>` through its
   sanitizer) and CSS (`url(...)` in a style line, `themeCSS` or theme
   variables in an init directive or frontmatter). Mermaid decodes escapes
   on the way (YAML `\u0067` in shape data, CSS `\75 rl(`), so a literal check
   alone is not enough. So:
   1. mermaidSourceIsSafe refuses, before Mermaid sees it:
      - any backslash, except a `\n` line break on an ordinary line (not in
        shape data, a directive, frontmatter or a style line);
      - shape data (`@{...}`) outside a strict subset of YAML (identifier
        keys; plain or simply quoted values; no anchors, aliases, tags,
        explicit keys, block scalars or nesting), or with an `img` from
        another origin (lib/image-safety.ts decides);
      - any fetching tag (`<img`, `<image`, ...), a fetching attribute inside
        a tag, CSS `url(`/`@import`/`image-set(`, or the theme CSS keys;
      - sequence `properties` other than a plain object without `icon`
        (Mermaid draws the icon as an <image>), and `details`, `links` and
        `link` statements.
      A refused diagram shows its source as text, like one that fails to
      parse.
   2. MERMAID_SANITIZE is Mermaid's label sanitizer config, and
      MERMAID_SECURE_KEYS stops `%%{init}%%` and frontmatter from changing it
      or the theme CSS.
   3. sanitizeMermaidSvg strips foreign <image>/<img>, external <use> and
      non-fragment url() from the finished SVG before it is put in the page. */

import { imageDecision } from "./image-safety";

const FETCHING_TAGS = [
  "img",
  "image",
  "picture",
  "source",
  "video",
  "audio",
  "track",
  "input",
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

// As in HTML, `<` starts a tag only when the name follows at once, so
// `cost < base` is text.
const TAG_PATTERN = new RegExp(`<\\/?(?:${FETCHING_TAGS.join("|")})\\b`, "i");
const ATTR_IN_TAG_PATTERN = new RegExp(
  `<[a-z/!][^>]*?\\b(?:${FETCHING_ATTRS.join("|").replace(":", "\\:")})\\s*=`,
  "i",
);
const CSS_PATTERN = /url\s*\(|@import|image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|themeCSS|themeVariables/i;

const STYLE_LINE = /^\s*(?:style|classDef|linkStyle|class|click)\b/;

/** False when a backslash appears anywhere but as a `\n` line break on an
 *  ordinary line. Shape data, directives, frontmatter and style lines may
 *  not carry any. */
function backslashesAreSafe(code: string): boolean {
  const lines = code.split("\n");
  let inFrontmatter = lines[0]?.trim() === "---";
  let shapeDepth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (inFrontmatter && index > 0 && line.trim() === "---") {
      inFrontmatter = false;
      continue;
    }
    const sensitive =
      inFrontmatter || shapeDepth > 0 || line.includes("%%{") || line.includes("@{") || STYLE_LINE.test(line);
    for (let at = 0; at < line.length; at += 1) {
      if (line.startsWith("@{", at)) shapeDepth += 1;
      else if (line[at] === "}" && shapeDepth > 0) shapeDepth -= 1;
    }
    const rest = sensitive ? line : line.replace(/\\n/g, "");
    if (rest.includes("\\")) return false;
  }
  return true;
}

/** The key/value pairs of one `@{...}` body, or null when it steps outside
 *  the YAML subset we can judge exactly the way Mermaid's YAML parser would
 *  read it. */
function shapeDataPairs(body: string): [string, string][] | null {
  const pairs: [string, string][] = [];
  let i = 0;
  for (;;) {
    while (i < body.length && /[\s,]/.test(body[i])) i += 1;
    if (i >= body.length) return pairs;
    const key = /^(?:([A-Za-z_][\w-]*)|"([A-Za-z_][\w-]*)"|'([A-Za-z_][\w-]*)')[ \t]*:[ \t]*/.exec(
      body.slice(i),
    );
    if (!key) return null;
    i += key[0].length;
    const value = /^(?:"([^"\\\n]*)"|'([^'\n]*)'|([^\s,{}[\]"'&*!?|>%@`#:\\-][^\n,{}[\]#\\]*))/.exec(
      body.slice(i),
    );
    if (!value) return null;
    const bare = value[3]?.trimEnd();
    if (bare !== undefined && /:\s/.test(bare)) return null;
    i += value[0].length;
    if (i < body.length && !/[\s,]/.test(body[i])) return null;
    pairs.push([key[1] ?? key[2] ?? key[3], value[1] ?? value[2] ?? bare ?? ""]);
  }
}

function shapeDataIsSafe(code: string, allowedOrigins: readonly string[]): boolean {
  let from = 0;
  for (;;) {
    const open = code.indexOf("@{", from);
    if (open < 0) return true;
    const close = code.indexOf("}", open + 2);
    if (close < 0) return false;
    const body = code.slice(open + 2, close);
    if (body.includes("{")) return false;
    const pairs = shapeDataPairs(body);
    if (!pairs) return false;
    for (const [key, value] of pairs) {
      if (key.toLowerCase() === "img" && !imageDecision(value, allowedOrigins).allowed) return false;
    }
    from = close + 1;
  }
}

/* Sequence actor statements (`properties`, `details`, `links`, `link`),
   any case, wherever the lexer can take them. `properties` is
   JSON whose `icon` Mermaid draws as an <image> during render; it is run
   through Mermaid's sanitizer first, which decodes HTML entities, so only a
   plain `class`-style object passes. `details` copies a page element's text
   into those properties. `links`/`link` add a menu of links that skip the
   link-safety dialog. */
// Not anchored to a line start: Mermaid's lexer skips any whitespace and
// accepts these keywords right after `sequenceDiagram`, after `end`, after a
// directive it strips, or after an invalid character. So any
// `keyword <actor>:` form anywhere counts. Message text that happens to read
// "links x: ..." is refused too, an accepted false refusal.
// Mermaid's only newline token is \n (CR is normalized to LF), so the gap
// may hold any other whitespace but not a line break. Actor names may
// contain spaces.
const ACTOR_STATEMENT = /\b(properties|details|links?)[^\S\n\r]+[^\n\r:;]+?:([^\n\r;]*)/gi;
const PLAIN_PROPERTIES = /^[^:]*:\s*\{[\w\s":,.-]*\}\s*$/;

function actorStatementsAreSafe(code: string): boolean {
  // Checked in every diagram type: Mermaid detects the type after its own
  // preprocessing, so a literal "sequenceDiagram" test can be fooled. Other
  // types rarely have "links x:"; refusing those is an accepted false refusal.
  for (const [, keyword, rest] of code.matchAll(ACTOR_STATEMENT)) {
    if (keyword.toLowerCase() !== "properties") return false;
    if (!PLAIN_PROPERTIES.test(`:${rest}`) || /icon/i.test(rest)) return false;
  }
  return true;
}

/* Mermaid 11.16 preprocesses a diagram before it detects the type and lexes
   it (src/preprocess.ts): CRLF to LF, front matter removed, then `%%{...}%%`
   directives removed with this exact regex (src/diagram-api/regexes.ts), then
   `%%` comment lines removed. Removing a directive can join the text around
   it into a new token (`properties%%{wrap}%% a:`, `sequence%%{wrap}%%Diagram`),
   and front matter can hide an unclosed `%%{` that changes what a
   directive-strip of the raw text sees. So every check runs on the raw text,
   the raw text without directives, and Mermaid's own preprocessed form, and a
   directive without its closing `}%%` is refused outright. */
// Mermaid's regex uses the `s` flag; `[\s\S]` is the same without it.
const MERMAID_FRONT_MATTER = /^([^\S\n\r]*)-{3}\s*[\n\r]([\s\S]*?)[\n\r]\1-{3}\s*[\n\r]+/;
const MERMAID_DIRECTIVE = /%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi;
const MERMAID_COMMENT_LINE = /^\s*%%(?!{)[^\n]+\n?/gm;

/* Mermaid's encodeEntities (src/diagram-api/diagram.ts path, run on the
   preprocessed text right before the lexer): drops the last `;` of a
   style/classDef line that holds a `#`, which can join text into a new token
   (`style...#@;{ img: ... }` becomes `@{`), and masks `#word;` entities. */
function mermaidEncodeEntities(text: string): string {
  return text
    .replace(/style.*:\S*#.*;/g, (match) => match.slice(0, -1))
    .replace(/classDef.*:\S*#.*;/g, (match) => match.slice(0, -1))
    .replace(/#\w+;/g, (match) => {
      const inner = match.slice(1, -1);
      return /^\+?\d+$/.test(inner) ? `\uFB02\xB0\xB0${inner}\xB6\xDF` : `\uFB02\xB0${inner}\xB6\xDF`;
    });
}

function directivesAreClosed(code: string): boolean {
  for (const [directive] of code.matchAll(MERMAID_DIRECTIVE)) {
    if (!directive.endsWith("}%%")) return false;
  }
  return true;
}

function formIsSafe(code: string, allowedOrigins: readonly string[]): boolean {
  if (!directivesAreClosed(code)) return false;
  if (!backslashesAreSafe(code)) return false;
  if (!actorStatementsAreSafe(code)) return false;
  if (TAG_PATTERN.test(code) || ATTR_IN_TAG_PATTERN.test(code) || CSS_PATTERN.test(code)) return false;
  return shapeDataIsSafe(code, allowedOrigins);
}

/** Whether a Mermaid source may be rendered at all. */
export function mermaidSourceIsSafe(code: string, allowedOrigins: readonly string[]): boolean {
  const normalized = code.replace(/\r\n?/g, "\n");
  const withoutDirectives = normalized.replace(MERMAID_DIRECTIVE, "");
  const preprocessed = normalized
    .replace(MERMAID_FRONT_MATTER, "")
    .replace(MERMAID_DIRECTIVE, "")
    .replace(MERMAID_COMMENT_LINE, "")
    .trimStart();
  return [code, withoutDirectives, preprocessed, mermaidEncodeEntities(preprocessed)].every((form) =>
    formIsSafe(form, allowedOrigins),
  );
}

/** Mermaid's label sanitizer config (DOMPurify). */
export const MERMAID_SANITIZE = {
  FORBID_TAGS: FETCHING_TAGS,
  FORBID_ATTR: FETCHING_ATTRS,
};

/** Mermaid's default secure keys plus the sanitizer config and the theme
 *  CSS inputs, so a diagram's `%%{init}%%` or frontmatter can't set them. */
export const MERMAID_SECURE_KEYS = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "dompurifyConfig",
  "themeCSS",
  "themeVariables",
  "fontFamily",
  "altFontFamily",
];

const HREF = /\b(?:xlink:)?href\s*=\s*(["'])(.*?)\1/i;
const SRC = /\bsrc\s*=\s*(["'])(.*?)\1/i;

/** Second layer on the finished SVG: drop <image>/<img> that aren't ours and
 *  <use> pointing outside the document, and neutralise any url() that isn't
 *  a same-document #fragment. */
export function sanitizeMermaidSvg(svg: string, allowedOrigins: readonly string[]): string {
  const ours = (value: string | undefined) =>
    value !== undefined && imageDecision(value, allowedOrigins).allowed;
  return svg
    .replace(/<image\b[^>]*?(?:\/>|>[\s\S]*?<\/image\s*>|>)/gi, (tag) =>
      ours(HREF.exec(tag)?.[2]) ? tag : "",
    )
    .replace(/<img\b[^>]*>/gi, (tag) => (ours(SRC.exec(tag)?.[2]) ? tag : ""))
    .replace(/<use\b[^>]*?(?:\/>|>[\s\S]*?<\/use\s*>|>)/gi, (tag) => {
      const href = HREF.exec(tag)?.[2];
      return href === undefined || href.startsWith("#") ? tag : "";
    })
    .replace(/url\s*\(\s*(["']?)(?!#)[^)]*\)/gi, "none");
}
