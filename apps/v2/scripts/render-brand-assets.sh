#!/usr/bin/env bash
# Rasterize the FES AI mark (public/fes-ai.svg) into the bitmap icons:
# manifest icons, the maskable icon, the iOS touch icon and the email logo.
# The OG card (public/fes-ai-og.png) is hand-tuned; edit OG_SVG below.
# Needs rsvg-convert (brew install librsvg). Run from apps/v2:
#   bash scripts/render-brand-assets.sh
set -euo pipefail
export PATH="/opt/homebrew/bin:$PATH"
cd "$(dirname "$0")/.."
INK="#26251E"; PAGE="#F7F7F4"

# A full-bleed ink square with the three bars centered at `scale` of the
# canvas (the OS applies its own corner mask). Maskable sits further in so
# Android's crop never clips a bar.
icon() {
  local size=$1 scale=$2 out=$3
  python3 - "$size" "$scale" "$INK" "$PAGE" <<'PY' | rsvg-convert -w "$size" -h "$size" -o "$out"
import sys
s, sc, ink, page = float(sys.argv[1]), float(sys.argv[2]), sys.argv[3], sys.argv[4]
u = s * sc / 12
o = (s - 12 * u) / 2
d = f"M{o+2*u:.2f} {o+3*u:.2f}H{o+10*u:.2f}M{o+2*u:.2f} {o+6*u:.2f}H{o+8*u:.2f}M{o+2*u:.2f} {o+9*u:.2f}H{o+6*u:.2f}"
print(f'<svg xmlns="http://www.w3.org/2000/svg" width="{int(s)}" height="{int(s)}" viewBox="0 0 {s} {s}"><rect width="{s}" height="{s}" fill="{ink}"/><path d="{d}" stroke="{page}" stroke-width="{1.5*u:.2f}" stroke-linecap="round" fill="none"/></svg>')
PY
}

icon 192 0.5 public/icons/icon-192.png
icon 512 0.5 public/icons/icon-512.png
icon 512 0.38 public/icons/icon-maskable-512.png
icon 180 0.48 app/apple-icon.png
rsvg-convert -w 96 -h 96 public/fes-ai.svg -o public/fes-ai-mark.png

OG_SVG='<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#F7F7F4"/>
<g transform="translate(96 96) scale(3)"><rect width="22" height="22" rx="5" fill="#26251E"/><path d="M7 8h8M7 11h6M7 14h4" stroke="#F7F7F4" stroke-width="1.5" stroke-linecap="round" fill="none"/></g>
<text x="182" y="141" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="36" fill="#26251E">FES AI</text>
<text x="96" y="390" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="54" letter-spacing="-1" fill="#26251E">Find anything in food equipment.</text>
<text x="96" y="458" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="54" letter-spacing="-1" fill="#6E6D68">Service companies, parts, brands and reps.</text>
</svg>'
printf '%s' "$OG_SVG" | rsvg-convert -w 1200 -h 630 -o public/fes-ai-og.png
echo "rendered FES AI brand assets"
