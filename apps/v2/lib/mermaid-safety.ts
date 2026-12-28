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
      put in the page: it re-tokenizes the SVG as the HTML parser would and
      writes it back in one canonical form (quoted, escaped values; no
      comments or CDATA). Every attribute value and <style> body is decoded
      once and read as CSS (no escapes, no fetching function, no url() but a
      #fragment); foreign <image>/<img> (a plain data:image is kept),
      non-fragment <use>/<feImage>, href-swapping animations and fetching
      HTML elements are dropped, and srcset, background, poster and the like
      go from every element. Mermaid itself runs in a frame with no network
      (lib/mermaid-frame.ts), so this barrier is about what the page shows. */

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
const CSS_PATTERN = /(?<![\w-])url\s*\(|@import|image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|themeCSS/i;

// A statement that can carry CSS, where a statement starts (the line start or
// after a `;`, past any whitespace): flowchart/state/class/block/requirement
// `style`, `classDef`, `linkStyle`, `class`, `cssClass`, `click`, and C4
// `Update...Style(` anywhere. The same words inside a label (`First class
// mail`) are text. Mermaid's encodeEntities matches `style` anywhere, but only
// to drop a `;`, and mermaidEncodeEntities mirrors that as is.
const STYLE_LINE = /(?:^|;)\s*(?:style|classDef|linkStyle|class|cssClass|click)\b|Update\w*Style\s*\(/i;
const STYLE_WORD = /\b(?:style|classDef|linkStyle|class|cssClass|click)\b/i;

/* Also a style line: one of those words anywhere outside label text, so
   flowchart `end style A ...` and state `[*] --> A style A ...` count.
   Label text is quoted strings, bracketed and piped labels, and message or
   transition text after an arrow and a `:`. */
function isStyleLine(line: string): boolean {
  if (STYLE_LINE.test(line)) return true;
  const outsideLabels = line
    .replace(/"[^"]*"/g, '""')
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|\|[^|]*\|/g, " ");
  return outsideLabels.split(";").some((segment) => {
    const message = /^(.*?(?:--|->|-\)|-x|==|-\.)[^:]*):/.exec(segment);
    return STYLE_WORD.test(message ? message[1] : segment);
  });
}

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
      inFrontmatter || shapeDepth > 0 || line.includes("%%{") || line.includes("@{") || isStyleLine(line);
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
export const escapeAttr = (text: string) => escapeText(text).replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** CSS with no way to fetch: no escapes (`\75 rl(` is `url(`), no url()
 *  other than a same-document #fragment, no image-set()/image()/
 *  cross-fade()/src()/@import. */
/** Replaces every url() that isn't a same-document #fragment (quoted or
 *  not) with `none`. CSS closes an unclosed url( at the end of the input, so
 *  one may run to the end. Scanned in code, not a regex lookahead, so long
 *  runs of spaces stay linear. */
function neutraliseUrls(css: string): string {
  const open = /url\s*\(/gi;
  let out = "";
  let from = 0;
  for (let match = open.exec(css); match; match = open.exec(css)) {
    let at = open.lastIndex;
    while (at < css.length && /\s/.test(css[at])) at += 1;
    if (css[at] === '"' || css[at] === "'") {
      at += 1;
      while (at < css.length && /\s/.test(css[at])) at += 1;
    }
    if (css[at] === "#") continue;
    const close = css.indexOf(")", open.lastIndex);
    const end = close < 0 ? css.length : close + 1;
    out += `${css.slice(from, match.index)}none`;
    from = end;
    open.lastIndex = end;
  }
  return out + css.slice(from);
}

const FETCHING_FUNCTION = /(?:-webkit-)?image-set\s*\(|\bimage\s*\(|cross-fade\s*\(|(?<![\w-])src\s*\(/gi;

/** CSS with no way to fetch: no escapes (`\75 rl(` is `url(`), no url()
 *  other than a same-document #fragment, no image-set()/image()/
 *  cross-fade()/src()/@import. */
function cleanCss(css: string): string {
  return neutraliseUrls(css.replace(/\\/g, ""))
    .replace(FETCHING_FUNCTION, "none(")
    .replace(/@import/gi, "@x-import");
}

/** Whether cleaned CSS really is clean: checked on every CSS value and
 *  <style> text as it is written out, and the whole SVG is refused if not. */
function cssIsClean(css: string): boolean {
  FETCHING_FUNCTION.lastIndex = 0;
  return !css.includes("\\") && !/@import/i.test(css) && !FETCHING_FUNCTION.test(css) && neutraliseUrls(css) === css;
}

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i;

/* Elements dropped with everything inside them, and attributes dropped from
   any element. Mermaid's own output never has them; HTML in a label could. */
const DROPPED_ELEMENTS = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet", "link", "meta", "base",
  "audio", "video", "source", "track", "picture", "input", "portal", "fencedframe",
]);
const DROPPED_ATTRS = new Set([
  "srcset", "imagesrcset", "background", "poster", "ping", "lowsrc", "dynsrc", "formaction",
  "action", "data", "codebase", "archive", "longdesc", "manifest", "profile", "icon", "xml:base",
  "attributionsrc",
]);
const ANIMATION_ELEMENTS = new Set(["set", "animate", "animatetransform", "animatemotion", "animatecolor"]);
/* What an animation may change: ordinary geometry and paint. Anything else
   (href, src, xml:base, event handlers, ...) drops it. */
const ANIMATABLE = new Set([
  "x", "y", "cx", "cy", "r", "rx", "ry", "x1", "y1", "x2", "y2", "width", "height", "d", "points",
  "transform", "opacity", "fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width",
  "stroke-dasharray", "stroke-dashoffset", "stop-color", "stop-opacity", "visibility", "display", "offset",
]);
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const SAFE_NAME = /^[a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?$/;
/* Open in new tab parses the SVG as XML, where a prefix can bind any
   namespace (`<s:script>`). Elements may have no prefix; attributes only
   xlink:, xml: and xmlns. */
const ALLOWED_PREFIX = /^(?:xlink|xml|xmlns):/i;
/* Attributes that are never CSS: URLs (checked as URLs) and plain text. All
   others (style, fill, stroke, filter, mask, clip-path, marker-*, cursor,
   animation values, ...) are read as CSS. */
const NOT_CSS = /^(?:(?:xlink:)?href|src|id|class|title|alt|role|lang|name|tabindex|attributename|attributetype|xml:lang|xml:space|xmlns(?::[\w.-]+)?|xlink:title|aria-[\w-]+|data-[\w-]+)$/i;

/** An attribute value as it is written out: decoded once, with no CSS
 *  escapes (backslashes), and cleaned as CSS unless the attribute is never
 *  CSS. Every check runs on this value. */
function attrValue(name: string, raw: string): string {
  const value = decodeOnce(raw).replace(/\\/g, "");
  return NOT_CSS.test(name) ? value : cleanCss(value);
}

/** The text of a <style> as CSS will see it: any markup inside removed
 *  first, then decoded and cleaned once as a whole. */
function styleText(body: string): string {
  return cleanCss(decodeOnce(body.replace(/<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$)/g, "")));
}
const isHref = (name: string) => /(?:^|:)href$/i.test(name);

type Tag = { name: string; attrs: [string, string][]; selfClosing: boolean; end: number };

/** Reads one tag the way the HTML tokenizer does, starting at the name.
 *  Values may be double-quoted, single-quoted or unquoted. Null at EOF. */
function readTag(svg: string, from: number): Tag | null {
  let i = from;
  while (i < svg.length && !/[\s/>]/.test(svg[i])) i += 1;
  const name = svg.slice(from, i);
  const attrs: [string, string][] = [];
  let selfClosing = false;
  for (;;) {
    while (i < svg.length && /[\s/]/.test(svg[i])) {
      selfClosing = svg[i] === "/";
      i += 1;
    }
    if (i >= svg.length) return null;
    if (svg[i] === ">") return { name, attrs, selfClosing, end: i + 1 };
    selfClosing = false;
    const nameStart = i;
    i += 1;
    while (i < svg.length && !/[\s/>=]/.test(svg[i])) i += 1;
    const attrName = svg.slice(nameStart, i);
    while (i < svg.length && /\s/.test(svg[i])) i += 1;
    let value = "";
    if (svg[i] === "=") {
      i += 1;
      while (i < svg.length && /\s/.test(svg[i])) i += 1;
      const quote = svg[i];
      if (quote === '"' || quote === "'") {
        const close = svg.indexOf(quote, i + 1);
        if (close < 0) return null;
        value = svg.slice(i + 1, close);
        i = close + 1;
      } else {
        const valueStart = i;
        while (i < svg.length && !/[\s>]/.test(svg[i])) i += 1;
        value = svg.slice(valueStart, i);
      }
    }
    attrs.push([attrName, value]);
  }
}

/** Whether a start tag may stay, judged on every attribute (decoded once):
 *  <image>/<img> only with our images in every href and src, other elements
 *  only #fragment hrefs (<use>, <feImage>, ...; <a> links are left to the
 *  link-safety dialog), and no animation that swaps an href or src. */
function tagIsAllowed(name: string, attrs: [string, string][], ours: (value: string) => boolean): boolean {
  const lower = name.toLowerCase();
  if (DROPPED_ELEMENTS.has(lower)) return false;
  if (ANIMATION_ELEMENTS.has(lower) && attrs.some(([key, value]) => /^attributename$/i.test(key) && !ANIMATABLE.has(value.trim().toLowerCase()))) {
    return false;
  }
  const image = lower === "image" || lower === "img";
  for (const [key, value] of attrs) {
    if (image && (isHref(key) || /^src$/i.test(key)) && !ours(value)) return false;
    if (!image && lower !== "a" && isHref(key) && !value.trimStart().startsWith("#")) return false;
  }
  return true;
}

/** Second layer on the finished SVG, the barrier for anything shown in the
 *  page. The SVG is re-tokenized the way the browser's HTML parser reads it
 *  and written back out in one canonical form, so what is checked is exactly
 *  what the page will parse: comments, CDATA and processing instructions are
 *  dropped, text keeps no `<`, and every attribute value (quoted or not) is
 *  decoded once, read as CSS (presentation attributes like fill, mask and
 *  filter are CSS-parsed: no escapes, no fetching function but a #fragment
 *  url()) and re-quoted. <style> text is cleaned the same way. Then
 *  tagIsAllowed drops foreign <image>/<img> (a plain data:image, C4's person
 *  icon, is kept), non-fragment <use>/<feImage>, href-swapping animations and
 *  fetching HTML elements with their contents, and srcset, background,
 *  poster and other fetching attributes, and src outside <img>/<image>, go
 *  everywhere. */
export function sanitizeMermaidSvg(svg: string, allowedOrigins: readonly string[]): string {
  const ours = (value: string) => DATA_IMAGE.test(value) || imageDecision(value, allowedOrigins).allowed;
  /* An allowed image is written as the absolute URL it was judged as:
     Open in new tab has a blob: base, where a relative or slashless value
     (`https:host/x.png`) would resolve somewhere else. */
  const imageUrl = (value: string) => {
    if (DATA_IMAGE.test(value)) return value;
    const decision = imageDecision(value, allowedOrigins);
    return decision.allowed ? decision.src : value;
  };
  let out = "";
  let usesXlink = false;
  let root: { at: number; declaresXlink: boolean } | null = null;
  let skip: { name: string; depth: number } | null = null;
  let i = 0;
  while (i < svg.length) {
    const lt = svg.indexOf("<", i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    if (text && !skip) out += text;
    if (lt < 0) break;
    i = lt;
    if (svg.startsWith("<!--", i)) {
      const close = svg.slice(i + 4).search(/--!?>/);
      i = close < 0 ? svg.length : i + 4 + close + svg.slice(i + 4 + close).indexOf(">") + 1;
      continue;
    }
    if (svg.startsWith("<![CDATA[", i)) {
      const close = svg.indexOf("]]>", i);
      i = close < 0 ? svg.length : close + 3;
      continue;
    }
    if (svg[i + 1] === "!" || svg[i + 1] === "?") {
      const close = svg.indexOf(">", i);
      i = close < 0 ? svg.length : close + 1;
      continue;
    }
    const isEnd = svg[i + 1] === "/";
    if (!/[a-zA-Z]/.test(svg[i + (isEnd ? 2 : 1)] ?? "")) {
      if (!skip) out += "&lt;";
      i += 1;
      continue;
    }
    const tag = readTag(svg, i + (isEnd ? 2 : 1));
    if (!tag) break;
    i = tag.end;
    const lower = tag.name.toLowerCase();
    if (skip) {
      if (lower === skip.name && !tag.selfClosing) skip.depth += isEnd ? -1 : 1;
      if (skip.depth === 0) skip = null;
      continue;
    }
    if (isEnd) {
      // Every <style> is written out closed (below), so a stray </style> goes.
      if (SAFE_NAME.test(tag.name) && !tag.name.includes(":") && lower !== "style") out += `</${tag.name}>`;
      continue;
    }
    const prefixed = tag.name.includes(":");
    const attrs = tag.attrs.map(([key, value]): [string, string] => [key, attrValue(key, value)]);
    if (!SAFE_NAME.test(tag.name) || prefixed || !tagIsAllowed(tag.name, attrs, ours)) {
      if (!tag.selfClosing && !VOID_ELEMENTS.has(lower)) skip = { name: lower, depth: 1 };
      continue;
    }
    const seen = new Set<string>();
    let written = "";
    for (const [key, value] of attrs) {
      const keyLower = key.toLowerCase();
      if (!SAFE_NAME.test(key) || seen.has(keyLower)) continue;
      seen.add(keyLower);
      if (key.includes(":") && !ALLOWED_PREFIX.test(key)) continue;
      if (DROPPED_ATTRS.has(keyLower) || keyLower.startsWith("on")) continue;
      if (keyLower === "src" && lower !== "img" && lower !== "image") continue;
      // A link can't run script or open a data: document (images keep data:).
      if (lower !== "img" && lower !== "image" && isHref(key) && /^(?:javascript|vbscript|data):/i.test(value.replace(/[\s\x00-\x1f]/g, ""))) continue;
      if (!NOT_CSS.test(key) && !cssIsClean(value)) return "";
      const image = (lower === "img" || lower === "image") && (isHref(key) || keyLower === "src");
      written += ` ${key}="${escapeAttr(image ? imageUrl(value) : value)}"`;
      if (keyLower.startsWith("xlink:")) usesXlink = true;
    }
    if (lower === "svg" && !root) root = { at: out.length + 1 + tag.name.length + written.length, declaresXlink: seen.has("xmlns:xlink") };
    if (lower === "style") {
      /* An HTML <style> (in a label, desc or title, or after a breakout)
         ignores a self-closing slash and is raw text up to `</style`. So any
         <style>, self-closed or not, takes everything up to the next
         `</style`, and is written out as one element holding only that
         text, cleaned once. */
      const close = svg.slice(i).search(/<\/style[\s/>]/i);
      const body = close < 0 ? svg.slice(i) : svg.slice(i, i + close);
      const end = close < 0 ? -1 : svg.indexOf(">", i + close);
      i = end < 0 ? svg.length : end + 1;
      const css = styleText(body);
      if (!cssIsClean(css)) return "";
      out += `<${tag.name}${written}>${escapeText(css)}</${tag.name}>`;
      continue;
    }
    // Open in new tab parses the SVG as XML, where a <br> has to be closed.
    out += `<${tag.name}${written}${tag.selfClosing || VOID_ELEMENTS.has(lower) ? "/" : ""}>`;
  }
  // Open in new tab parses the SVG as XML, where an undeclared xlink:
  // prefix is an error.
  if (usesXlink && root && !root.declaresXlink) {
    out = `${out.slice(0, root.at)} xmlns:xlink="http://www.w3.org/1999/xlink"${out.slice(root.at)}`;
  }
  return out;
}
