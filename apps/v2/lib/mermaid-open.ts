/** The `.dark` page background in `app/globals.css`. A static copy, because
 *  the new tab is a bare SVG blob with no access to the app's CSS. */
export const DARK_DIAGRAM_BACKGROUND = "#22211c";

/** The links in a scrubbed SVG, which writes every value quoted and escaped. */
const LINK_TAG = /<a\b[^>]*>/gi;
const LINK_ADDRESS = /\s(?:xlink:)?href="[^"]*"/gi;

/** The SVG to open in a new tab. A dark diagram has light text and lines
 *  drawn for a dark page, so it gets the dark background on its root `<svg>`;
 *  the browser paints a root's background over the whole tab. In the chat a
 *  link asks before it opens; a bare SVG can't ask, so it has no links. */
export function svgForNewTab(scrubbed: string, dark: boolean): string {
  const svg = scrubbed.replace(LINK_TAG, (tag) => tag.replace(LINK_ADDRESS, ""));
  if (!dark) return svg;
  const root = /^(\s*<svg\b)([^>]*)>/.exec(svg);
  if (!root) return svg;
  const [whole, open, attributes] = root;
  const background = `background:${DARK_DIAGRAM_BACKGROUND}`;
  const styled = /(\sstyle=")/.test(attributes)
    ? attributes.replace(/(\sstyle=")/, `$1${background};`)
    : `${attributes} style="${background}"`;
  return `${open}${styled}>${svg.slice(whole.length)}`;
}
