/* What an HTML or SVG artifact may load, and what happens to the rest.

   An artifact can use what it brings along: inline script and style, and
   data: or blob: files. Images may also come from our own origins, the rule
   chat already follows (lib/image-safety.ts). Anything else is refused, the
   artifact shows without it, and one line names the sites. */

import { firstPartyImageOrigins } from "./image-safety";

export const BLOCKED_SITES_LABEL = "Blocked content from other sites:";

export function htmlFrameCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src 'unsafe-inline' data: blob:",
    ["img-src data: blob:", ...firstPartyImageOrigins()].join(" "),
    "font-src data: blob:",
    "media-src data: blob:",
    "connect-src data: blob:",
    "worker-src data: blob:",
    "frame-src mailto: tel:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/* Takes peer connections away before the artifact's own code runs, and notes
   each other site it was kept from, once.

   In a frame it also keeps links from replacing the artifact. The base makes
   "#part" scroll, where a srcdoc would load the page around it, and a link to
   anywhere else does nothing, whichever button opens it. It listens before the
   artifact's own handlers run, because one of those may stop the event. */
const guard = (tell: string) => `(function(){
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection'].forEach(function(name){ Reflect.deleteProperty(window, name); });
  var sites = [];
  function blocked(address){
    var site = '';
    try { if (/^(http|ws)s?:/i.test(address)) site = new URL(address).host; } catch (e) {}
    if (!site || sites.indexOf(site) >= 0) return;
    sites.push(site);
    ${tell}
  }
  document.addEventListener('securitypolicyviolation', function(event){ blocked(event.blockedURI); });
  if (location.href !== 'about:srcdoc') return;
  var base = document.createElement('base');
  base.href = location.href;
  document.head.appendChild(base);
  function onClick(event){
    var link = event.composedPath().find(function(node){ return /^(a|area)$/.test(node.localName) && node.matches('[*|href]'); });
    if (!link || event.button === 2) return;
    var href = typeof link.href === 'string' ? link.href : link.href.baseVal;
    if (/^(about:srcdoc)?#|^(mailto|tel|javascript|data|blob):/i.test(href)) return;
    event.preventDefault();
    blocked(href);
  }
  window.addEventListener('click', onClick, true);
  window.addEventListener('auxclick', onClick, true);
})();`;

/* The app shows the line under the frame (blocked-sites.tsx). */
const TELL_APP = `parent.postMessage({ type: 'whirl-html-blocked', site: site }, '*');`;

/* A page of its own has no app around it, so the line goes above the body,
   where no layout of the artifact's can hide or overlap it. */
const SHOW_LINE = `var line = document.getElementById('blocked-sites');
    if (!line) {
      line = document.createElement('div');
      line.id = 'blocked-sites';
      line.style.cssText = 'all:initial;display:block;padding:8px 16px;border-bottom:1px solid var(--whirl-border);background:var(--whirl-bg);color:var(--whirl-muted);font:12px/20px var(--whirl-font-sans);overflow-wrap:anywhere';
      document.documentElement.insertBefore(line, document.body);
    }
    line.textContent = '${BLOCKED_SITES_LABEL} ' + sites.join(', ');`;

/** Goes first in the document: a policy covers only what comes after it, and
 *  the guard sets a base, which the policy refuses. */
export function htmlFrameHead({ standalone }: { standalone: boolean }): string {
  return `<script>${guard(standalone ? SHOW_LINE : TELL_APP)}</script>
<meta http-equiv="Content-Security-Policy" content="${htmlFrameCsp()}" />`;
}
