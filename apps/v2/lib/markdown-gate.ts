/* The image gate's place in Streamdown's rehype chain, shared by
   components/thread/markdown.tsx and its tests.

   Streamdown runs our rehypePlugins, then appends the math plugin's rehype
   step and (while streaming) the animate step. So the gate runs twice: after
   Streamdown's own raw, sanitize and harden steps, and again right after
   KaTeX, by wrapping the math plugin's rehype step in a preset. The second
   pass is a separate function on purpose: unified keeps only the first use
   of a plugin function, so reusing rehypeImageGate there would silently
   drop it. The animate step only splits text into spans and adds no
   elements that load. */

import type { MathPlugin } from "@streamdown/math";
import { defaultRehypePlugins, type StreamdownProps } from "streamdown";

import { firstPartyImageOrigins, rehypeImageGate } from "./image-safety";

type PluggableList = NonNullable<StreamdownProps["rehypePlugins"]>;

function rehypeImageGateAfterMath(options: { allowedOrigins: readonly string[] }) {
  return rehypeImageGate(options);
}

/** Streamdown's default chain plus the gate. */
export function gatedRehypePlugins(
  allowedOrigins: readonly string[] = firstPartyImageOrigins(),
): PluggableList {
  return [
    defaultRehypePlugins.raw,
    defaultRehypePlugins.sanitize,
    defaultRehypePlugins.harden,
    [rehypeImageGate, { allowedOrigins }],
  ];
}

/** The math plugin with the gate re-run after KaTeX. */
export function gatedMath(
  math: MathPlugin,
  allowedOrigins: readonly string[] = firstPartyImageOrigins(),
): MathPlugin {
  return {
    ...math,
    rehypePlugin: { plugins: [math.rehypePlugin, [rehypeImageGateAfterMath, { allowedOrigins }]] },
  };
}
