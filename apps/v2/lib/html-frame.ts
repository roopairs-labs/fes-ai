/* Builds the host document whirl's HTML artifacts render inside. The model
   writes a self-contained body fragment styled with --whirl-* theme tokens
   (convex/inference/htmlTheme.ts); here we define those tokens for the
   current light/dark theme, add a reset and a height reporter, and wrap
   the fragment. Ported from apps/legacy/app/lib/html-frame.ts — keep the
   token names in sync with the backend. */

import { htmlFrameCsp, htmlFrameHead } from "./html-frame-csp";

type ThemeVars = Record<string, string>;

const LIGHT: ThemeVars = {
  "--whirl-bg": "#f7f7f4",
  "--whirl-surface": "#f2f1ed",
  "--whirl-surface-2": "#ebeae5",
  "--whirl-fg": "#26251e",
  "--whirl-muted": "#6e6d68",
  "--whirl-border": "rgba(38,37,30,0.1)",
  "--whirl-accent": "#1a8656",
  "--whirl-accent-soft": "rgba(26,134,86,0.12)",
  "--whirl-accent-fg": "#f7f7f4",
  "--whirl-success": "#1a8656",
  "--whirl-warning": "#d97706",
  "--whirl-danger": "#cf2d56",
  "--whirl-radius": "4px",
  "--whirl-font-sans":
    'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  "--whirl-font-mono":
    'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  "--whirl-shadow": "0 1px 2px rgba(0,0,0,0.06), 0 8px 24px rgba(0,0,0,0.06)",
};

const DARK: ThemeVars = {
  "--whirl-bg": "#1a1915",
  "--whirl-surface": "rgba(247,247,244,0.045)",
  "--whirl-surface-2": "rgba(247,247,244,0.08)",
  "--whirl-fg": "#edece6",
  "--whirl-muted": "#a8a7a0",
  "--whirl-border": "rgba(247,247,244,0.1)",
  "--whirl-accent": "#3fb27f",
  "--whirl-accent-soft": "rgba(63,178,127,0.18)",
  "--whirl-accent-fg": "#10170f",
  "--whirl-success": "#4cbf8a",
  "--whirl-warning": "#fbbf24",
  "--whirl-danger": "#e8698a",
  "--whirl-radius": "4px",
  "--whirl-font-sans":
    'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  "--whirl-font-mono":
    'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  "--whirl-shadow": "0 1px 2px rgba(0,0,0,0.4), 0 8px 24px rgba(0,0,0,0.35)",
};

/** The same palette, posted into a React artifact's frame on every theme
 *  change — see components/thread/artifacts/react-frame-view.tsx. Shared so
 *  the two runtimes can never drift apart. */
export function whirlThemeTokens(dark: boolean): ThemeVars {
  return dark ? DARK : LIGHT;
}

const varsBlock = (vars: ThemeVars) =>
  Object.entries(vars)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join("\n");

function fixedTokensCss(dark: boolean): string {
  return `:root {\n${varsBlock(dark ? DARK : LIGHT)}\n  color-scheme: ${dark ? "dark" : "light"};\n}`;
}

function baseResetCss(fill: boolean): string {
  /* fill (the side panel / standalone stage) pins html+body to the frame's
     height so app-style content ("height: 100%" game containers, canvas
     stages) has a real chain to resolve against instead of collapsing;
     longer documents still scroll. Inline cards keep auto height — it's
     what the height reporter measures. */
  return `*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; ${fill ? "height: 100%;" : ""} }
body {
  font-family: var(--whirl-font-sans);
  color: var(--whirl-fg);
  background: ${fill ? "var(--whirl-bg)" : "transparent"};
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  /* Oversized authored layouts scroll inside the sandbox instead of
     widening or being clipped by a narrow chat/sidebar container. */
  overflow-x: auto;
  max-width: 100%;
  overflow-wrap: anywhere;
}
a { color: var(--whirl-accent); }
:focus-visible { outline: 2px solid var(--whirl-accent); outline-offset: 2px; }
img, svg, canvas, video { max-width: 100%; height: auto; }
code, pre { font-family: var(--whirl-font-mono); }
::selection { background: var(--whirl-accent-soft); }`;
}

/* The in-frame agent. Reports the rendered height up to the parent so an
   inline card can size its iframe to the content — and recognizes
   "app-style" content (games, 3D scenes, anything viewport-sized) that
   auto-height can only squish or inflate. Content-height sizing is a
   feedback loop for such documents: their height IS the viewport, so
   every height the parent applies becomes the next report. On detection
   it tells the parent to switch to a fixed stage instead
   ('whirl-html-app') and pins html+body to that stage's height.

   Detection: a <canvas> anywhere, viewport units / full-height styles on
   the document's own elements, or the loop's signature itself — a document
   that grows with the viewport and stays a constant hair above it. (The
   card reaches its height over a few frames, so the viewport also grows
   under ordinary content, which keeps its height.) Harmless in the side
   panel (already a fixed stage; messages are ignored). */
const FRAME_AGENT = `(function(){
  var appMode = false;
  var creep = 0, lastVh = 0, lastDelta = -1, lastH = 0;
  function goApp(){
    if (appMode) return;
    appMode = true;
    document.documentElement.style.height = '100%';
    document.body.style.height = '100%';
    document.body.style.padding = '0';
    try { parent.postMessage({ type: 'whirl-html-app' }, '*'); } catch (e) {}
  }
  function wantsViewport(){
    if (document.querySelector('canvas')) return true;
    var styles = document.querySelectorAll('style');
    for (var i = 0; i < styles.length; i++) {
      if (/100(d|s|l)?vh/.test(styles[i].textContent || '')) return true;
    }
    var nodes = document.querySelectorAll('[style]');
    for (var j = 0; j < nodes.length; j++) {
      var st = nodes[j].getAttribute('style') || '';
      if (/100(d|s|l)?vh/.test(st) || /height:\\s*100%/.test(st)) return true;
    }
    return false;
  }
  function send(){
    try {
      if (wantsViewport()) goApp();
      if (appMode) return;
      var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
      var d = h - window.innerHeight;
      if (d > 0 && d <= 64 && h > lastH && window.innerHeight > lastVh && Math.abs(d - lastDelta) <= 2) {
        creep++;
        if (creep >= 3) { goApp(); return; }
      } else {
        creep = 0;
      }
      lastDelta = d;
      lastH = h;
      lastVh = Math.max(lastVh, window.innerHeight);
      parent.postMessage({ type: 'whirl-html-height', height: h }, '*');
    } catch (e) {}
  }
  window.addEventListener('load', send);
  window.addEventListener('resize', send);
  document.addEventListener('DOMContentLoaded', send);
  if (window.ResizeObserver) { try { new ResizeObserver(send).observe(document.documentElement); } catch (e) {} }
  [50, 250, 800, 2000].forEach(function(t){ setTimeout(send, t); });
})();`;

/**
 * Pull the renderable fragment out of whatever the model produced. It's
 * instructed to write a body fragment, but if it wraps the output in a
 * full document we lift the body (hoisting any <head> styles) so wrapping
 * stays clean instead of nesting <html> inside <body>.
 */
export function normalizeHtmlFragment(raw: string): string {
  let html = raw.trim();
  html = html.replace(/^<!doctype[^>]*>/i, "").trim();

  /* Greedy to the LAST </body> — a stray "</body>" inside a <script> or
     text node must not truncate the real body content. */
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  if (bodyMatch) {
    const beforeBody = html.slice(0, bodyMatch.index);
    const headStyles = (
      beforeBody.match(/<style[\s\S]*?<\/style>/gi) ?? []
    ).join("\n");
    return `${headStyles}\n${bodyMatch[1]}`.trim();
  }

  return html
    .replace(/<\/?html[^>]*>/gi, "")
    .replace(/<\/?head[^>]*>/gi, "")
    .replace(/<\/?body[^>]*>/gi, "")
    .trim();
}

/** The iframe srcDoc for an in-app artifact. `fill` = side panel (solid
 * background, no outer padding); otherwise an inline card (transparent,
 * padded). */
export function buildHtmlSrcDoc(
  html: string,
  { dark, fill = false }: { dark: boolean; fill?: boolean },
): string {
  const padding = fill ? "0" : "14px";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
${htmlFrameHead({ standalone: false })}
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
${fixedTokensCss(dark)}
${baseResetCss(fill)}
body { padding: ${padding}; }
</style>
</head>
<body>
${normalizeHtmlFragment(html)}
<script>${FRAME_AGENT}</script>
</body>
</html>`;
}

/**
 * A complete, self-contained HTML file of just the artifact — the theme
 * tokens, the base reset, its policy, and the fragment itself, exactly what
 * renders in the sandbox. Deliberately NO branding chrome: a download is the
 * user's HTML and nothing else. Theme is baked from the download-time `dark`.
 */
export function buildStandaloneHtmlDoc(
  html: string,
  title: string,
  { dark }: { dark: boolean },
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
${htmlFrameHead({ standalone: true })}
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title || "Visualization")}</title>
<style>
${fixedTokensCss(dark)}
${baseResetCss(true)}
</style>
</head>
<body>
${normalizeHtmlFragment(html)}
</body>
</html>`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The only sandbox generated HTML ever runs in. Never add
 *  allow-same-origin: with allow-scripts it would let an artifact reach the
 *  app's cookies, storage and session. */
export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts allow-pointer-lock";

/**
 * A fixed page for opening an artifact with no share link in a new tab. The
 * artifact never runs in the page itself (a blob URL would give it the app's
 * origin): it runs in a full-window iframe with ARTIFACT_IFRAME_SANDBOX, its
 * document passed through an escaped srcdoc attribute. The page has no
 * script of its own, and the artifact's policy, which here also says where
 * that iframe may go. Downloads stay a plain file save (buildStandaloneHtmlDoc).
 */
export function buildSandboxedPreviewPage(
  html: string,
  title: string,
  { dark }: { dark: boolean },
): string {
  const inner = buildStandaloneHtmlDoc(html, title, { dark });
  const label = escapeHtml(title || "Visualization");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta http-equiv="Content-Security-Policy" content="${htmlFrameCsp()}" />
<title>${label}</title>
<style>html,body{margin:0;height:100%;background:${dark ? "#111" : "#fff"}}iframe{display:block;border:0;width:100%;height:100%}</style>
</head>
<body>
<iframe title="${label}" sandbox="${ARTIFACT_IFRAME_SANDBOX}" srcdoc="${escapeHtml(inner).replace(/'/g, "&#39;")}"></iframe>
</body>
</html>
`;
}
