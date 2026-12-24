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
      - on lines that can carry CSS or YAML (shape data, a directive,
        frontmatter or a style statement): any backslash, entity or
        Mermaid entity placeholder, CSS `url(`/`@import`/`image-set(`/
        `image(`/`cross-fade(` or `themeCSS`;
      - shape data (`@{...}`) outside a strict subset of YAML (identifier
        keys; plain or simply quoted values; no anchors, aliases, tags,
        explicit keys, block scalars or nesting), or with an `img` from
        another origin (lib/image-safety.ts decides);
      - any fetching tag (`<img`, `<image`, ...) or a fetching attribute
        inside a tag;
      - sequence `properties` other than a plain object without `icon`
        (Mermaid draws the icon as an <image>), and `details`, `links` and
        `link` statements.
      A refused diagram shows its source as text, like one that fails to
      parse.
   2. MERMAID_SANITIZE is Mermaid's label sanitizer config, and
      MERMAID_SECURE_KEYS stops `%%{init}%%` and frontmatter from changing it
      or the theme CSS.
   3. sanitizeMermaidSvg is the barrier for the finished SVG before it is
      put in the page: attribute values and <style> bodies are decoded once
      and cleaned (no CSS escapes or fetching functions in style contexts,
      no non-fragment url() anywhere), then foreign <image>/<img> (a plain
      data:image is kept) and external <use> are dropped. */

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
// Checked only on lines that can carry CSS (sensitiveText below), so a label
// like `getUrl(id)` or `Save image (png)` still draws. `themeVariables` is not
// listed: MERMAID_SECURE_KEYS already makes Mermaid ignore it.
const CSS_PATTERN = /url\s*\(|@import|image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|themeCSS/i;

// A statement that can carry CSS, anywhere on the line (statements may follow
// a `;`): flowchart/state/class/block/requirement `style`, `classDef`,
// `linkStyle`, `class`, `cssClass`, `click`, and C4 `Update...Style(`.
const STYLE_LINE = /\b(?:style|classDef|linkStyle|class|cssClass|click)\b|Style\s*\(/i;

// Mermaid's entity placeholders (encodeEntities turns `#92;` into these and
// decodes them back to `&#92;` after parsing, which a later HTML parse turns
// into a real backslash, a CSS escape).
const ENTITY_PLACEHOLDER = /\uFB02\xB0|\xB6\xDF/;

/* Any line can feed a CSS value: a sequence `rect`/`box` color and C4
   `$bgColor=` go straight into a `fill`. So every line is also read the way
   CSS would read it, after Mermaid's entity round trip (`#92;` and `&#92;`
   become a character) and CSS escapes (`\75 ` is `u`), and refused if that
   spells a fetching function. A function needs its `(` right after the name,
   so `Save image (png)` is text; `getUrl(` is one word. `new URL(x)` is
   refused, an accepted false refusal. */
const CSS_FETCH = /(?<![\w-])url\(|image-set\(|(?<![\w-])image\(|cross-fade\(|@import|themeCSS/i;
const NAMED_ENTITIES: Record<string, string> = {
  bsol: "\\", lpar: "(", rpar: ")", colon: ":", sol: "/", period: ".", commat: "@", num: "#",
  semi: ";", quot: '"', apos: "'", amp: "&", lt: "<", gt: ">", nbsp: " ", newline: "\n", tab: "\t",
};

/** A code point as text, or U+FFFD for 0, surrogates and out of range, as
 *  CSS and HTML do (String.fromCodePoint would throw on some of these). */
function codePointText(code: number): string {
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "\uFFFD";
}

function cssView(text: string): string {
  const entities = text
    .replace(/\uFB02\xB0\xB0/g, "&#")
    .replace(/\uFB02\xB0/g, "&")
    .replace(/\xB6\xDF/g, ";")
    .replace(/[&#](#?x[0-9a-f]+|#?\d+|\w+);/gi, (whole, ref: string) => {
      const bare = ref.replace(/^#/, "");
      if (/^x[0-9a-f]+$/i.test(bare)) return codePointText(Number.parseInt(bare.slice(1), 16));
      if (/^\d+$/.test(bare)) return codePointText(Number(bare));
      return NAMED_ENTITIES[bare.toLowerCase()] ?? whole;
    });
  return entities.replace(/\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([^\n0-9a-f]))/gi, (_m, hex?: string, char?: string) =>
    hex ? codePointText(Number.parseInt(hex, 16)) : (char ?? ""),
  );
}

/** The lines that can carry CSS or be decoded by Mermaid: frontmatter,
 *  directives, shape data and style statements. Ordinary lines (labels,
 *  messages, gantt rows) may hold anything else, including backslashes, since
 *  a label's HTML can't carry a style attribute (ATTR_IN_TAG_PATTERN). */
function sensitiveText(code: string): string {
  const lines = code.split("\n");
  let inFrontmatter = lines[0]?.trim() === "---";
  let shapeDepth = 0;
  const sensitive: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (inFrontmatter && index > 0 && line.trim() === "---") {
      inFrontmatter = false;
      continue;
    }
    const isSensitive =
      inFrontmatter || shapeDepth > 0 || line.includes("%%{") || line.includes("@{") || STYLE_LINE.test(line);
    for (let at = 0; at < line.length; at += 1) {
      if (line.startsWith("@{", at)) shapeDepth += 1;
      else if (line[at] === "}" && shapeDepth > 0) shapeDepth -= 1;
    }
    if (isSensitive) sensitive.push(line);
  }
  return sensitive.join("\n");
}

/** No backslash (YAML `\u` escapes, CSS `\75 rl(`), CSS fetch, entity or
 *  entity placeholder on a line that can carry CSS. */
function sensitiveTextIsSafe(code: string): boolean {
  const text = sensitiveText(code);
  if (text.includes("\\") || CSS_PATTERN.test(text) || ENTITY_PLACEHOLDER.test(text)) return false;
  // Mermaid's own encodeEntities drops a style line's last `;`, so a color
  // such as `fill:#f9f,stroke:#333;` is not an entity; any other `#word;`
  // or `&...;` on these lines would decode into CSS.
  return !/&[#\w]+;|#\w+;(?=.*[^;\s])/.test(text);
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
  // Only sequence diagrams have these statements. The test runs on every
  // checked form, including Mermaid's own preprocessed text, so a directive
  // splitting the word (`sequence%%{x}%%Diagram`) is still seen.
  if (!/sequenceDiagram/i.test(code)) return true;
  for (const match of code.matchAll(ACTOR_STATEMENT)) {
    const [, keyword, rest] = match;
    // Inside message or note text: the lexer's text token runs from a `:` to
    // the next newline, `;` or `#`, so a keyword after such a `:` is text.
    // Colons inside `@{...}` metadata don't count.
    const start = Math.max(...["\n", "\r", ";", "#"].map((c) => code.lastIndexOf(c, match.index - 1))) + 1;
    if (code.slice(start, match.index).replace(/@\{[^}]*\}/g, "").includes(":")) continue;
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
  if (CSS_FETCH.test(code) || CSS_FETCH.test(cssView(code))) return false;
  if (!sensitiveTextIsSafe(code)) return false;
  if (!actorStatementsAreSafe(code)) return false;
  if (TAG_PATTERN.test(code) || ATTR_IN_TAG_PATTERN.test(code)) return false;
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

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes character references once, as the browser will when the SVG is
 *  put in the page. Other named references (`&bsol;`, `&lpar;`, ...) are
 *  dropped rather than decoded; the checks below then see joined text. */
function decodeOnce(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);?/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      return codePointText(code);
    }
    const named = XML_ENTITIES[ref.toLowerCase()];
    if (named !== undefined && whole.endsWith(";")) return named;
    return "";
  });
}

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const escapeAttr = (text: string) => escapeText(text).replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** CSS with no way to fetch: no escapes (`\75 rl(` is `url(`), no url()
 *  other than a same-document #fragment, no image-set()/image()/
 *  cross-fade()/@import. */
function cleanCss(css: string): string {
  return css
    .replace(/\\/g, "")
    .replace(/url\s*\(\s*(["']?)(?!#)[^)]*\)/gi, "none")
    .replace(/(?:-webkit-)?image-set\s*\(|\bimage\s*\(|cross-fade\s*\(/gi, "none(")
    .replace(/@import/gi, "@x-import");
}

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i;

/** Second layer on the finished SVG, the barrier for anything shown in the
 *  page: every attribute value and <style> body is decoded once and cleaned
 *  (style contexts lose CSS escapes and fetching functions, every value loses
 *  non-fragment url()), then <image>/<img> that aren't ours or a plain
 *  data:image (C4's person icon) are dropped, and <use> pointing outside the
 *  document. */
export function sanitizeMermaidSvg(svg: string, allowedOrigins: readonly string[]): string {
  const ours = (value: string | undefined) =>
    value !== undefined && (DATA_IMAGE.test(value) || imageDecision(value, allowedOrigins).allowed);
  return svg
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_whole, open: string, body: string, close: string) =>
      `${open}${escapeText(cleanCss(decodeOnce(body)))}${close}`,
    )
    .replace(/<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi, (tag) =>
      tag.replace(/(\s[\w:.-]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (_attr, name: string, eq: string, dq?: string, sq?: string) => {
        const value = decodeOnce(dq ?? sq ?? "");
        const cleaned = /^\s*style$/i.test(name) ? cleanCss(value) : value.replace(/url\s*\(\s*(["']?)(?!#)[^)]*\)/gi, "none");
        return `${name}${eq}"${escapeAttr(cleaned)}"`;
      }),
    )
    .replace(/<image\b[^>]*?(?:\/>|>[\s\S]*?<\/image\s*>|>)/gi, (tag) =>
      ours(decodeOnce(HREF.exec(tag)?.[2] ?? "") || undefined) ? tag : "",
    )
    .replace(/<img\b[^>]*>/gi, (tag) => (ours(decodeOnce(SRC.exec(tag)?.[2] ?? "") || undefined) ? tag : ""))
    .replace(/<use\b[^>]*?(?:\/>|>[\s\S]*?<\/use\s*>|>)/gi, (tag) => {
      const href = HREF.exec(tag)?.[2];
      return href === undefined || href.startsWith("#") ? tag : "";
    })
    .replace(/url\s*\(\s*(["']?)(?!#)[^)]*\)/gi, "none");
}
