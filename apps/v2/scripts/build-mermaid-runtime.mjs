/* Builds public/mermaid-runtime.js: Mermaid's prebuilt browser bundle
 * followed by mermaid-runtime/frame.ts, for the network-denied frame in
 * lib/mermaid-frame.ts. The frame's CSP allows only the one script that
 * carries its nonce, so both halves ship as one file. The output is generated (3.5 MB,
 * gitignored); `predev` and `build` run this first. Without it the frame
 * never says it's ready and diagrams show as source.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";

import { iconColorsAsAttributes } from "../mermaid-runtime/icon-colors.ts";

const root = path.resolve(import.meta.dirname, "..");
const outfile = path.join(root, "public", "mermaid-runtime.js");

const mermaidFile = Bun.resolveSync("mermaid/dist/mermaid.min.js", root);
const mermaid = iconColorsAsAttributes(await Bun.file(mermaidFile).text());

const result = await Bun.build({
  entrypoints: [path.join(root, "mermaid-runtime", "frame.ts")],
  target: "browser",
  format: "iife",
  minify: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    // lib/mermaid-safety.ts reaches lib/site.ts; the frame never uses it.
    "process.env.NEXT_PUBLIC_SITE_URL": '""',
  },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("mermaid runtime build failed");
}
const frame = await result.outputs[0].text();

await writeFile(outfile, `${mermaid}\n;${frame}`);
const bytes = (await Bun.file(outfile).arrayBuffer()).byteLength;
console.log(`mermaid-runtime.js: ${(bytes / 1024 / 1024).toFixed(2)} MB`);
