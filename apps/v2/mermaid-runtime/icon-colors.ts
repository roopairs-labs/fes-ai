/* Mermaid colors its built-in icons with `style` attributes, then runs them
   through its label sanitizer, where MERMAID_SANITIZE (lib/mermaid-safety.ts)
   forbids `style`, so every icon came out solid black. The same colors as SVG
   attributes get through, and labels still can't carry a `style`. */

const ICON_STYLE =
  / style="((?:(?:fill|stroke|stroke-width|stroke-miterlimit|font-family|font-size): [^;"]+; ?)+)"/g;

/** Mermaid's bundle with its icons' colors written as SVG attributes. */
export function iconColorsAsAttributes(bundle: string): string {
  return bundle.replace(ICON_STYLE, (_, css: string) => css.replace(/([\w-]+): ([^;]+); ?/g, ' $1="$2"'));
}
