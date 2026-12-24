// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { createMathPlugin, type MathPlugin } from "@streamdown/math";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";

import { gatedMath, gatedRehypePlugins } from "./markdown-gate";

/* The chain components/thread/markdown.tsx hands Streamdown: a foreign image,
   in markdown or raw HTML, renders as a link-safety button and never as an
   <img>; a <picture> can't smuggle a srcset; our own images still render.
   Math and the streaming animation run after our rehype plugins, so the gate
   re-runs after KaTeX and the output is checked with both on. */

const GATE = ["https://ai.fes.directory"];
const SOURCE = [
  "Hi ![x](https://attacker.example/p.gif?q=secret) and ![y](https://ai.fes.directory/a.png)",
  '<img src="https://attacker.example/raw.gif">',
  '<picture><source srcset="https://attacker.example/s.png"><img src="https://ai.fes.directory/b.png"></picture>',
  "$$\\includegraphics{https://attacker.example/k.png} x^2$$",
].join("\n\n");

function render(
  source: string,
  options: { math?: MathPlugin; streaming?: boolean } = {},
): string {
  return renderToStaticMarkup(
    <Streamdown
      mode={options.streaming ? "streaming" : "static"}
      isAnimating={options.streaming}
      animated={options.streaming ? { animation: "fadeIn", sep: "char" } : false}
      linkSafety={{ enabled: true }}
      rehypePlugins={gatedRehypePlugins(GATE)}
      plugins={options.math ? { math: options.math } : undefined}
    >
      {source}
    </Streamdown>,
  );
}

function expectGated(html: string) {
  expect(html).not.toMatch(/src="https:\/\/attacker/);
  expect(html).not.toContain("srcset");
  // Both foreign images are link-safety buttons (streaming wraps each
  // character in a span, so the label is counted on the text). Without math
  // the bare URL in the $$ block is an ordinary link too.
  expect(html.match(/data-streamdown="link"/g)?.length).toBeGreaterThanOrEqual(2);
  expect(html.replace(/<[^>]+>/g, "").match(/Image from attacker\.example/g)?.length).toBe(2);
  expect(html).toContain('src="https://ai.fes.directory/a.png"');
  expect(html).toContain('src="https://ai.fes.directory/b.png"');
}

describe("markdown image gate", () => {
  test("static, no math", () => {
    expectGated(render(SOURCE));
  });

  test("with math and the streaming animation on", () => {
    const html = render(SOURCE, {
      math: gatedMath(createMathPlugin({ singleDollarTextMath: false }), GATE),
      streaming: true,
    });
    expectGated(html);
    expect(html).toContain("katex");
  });

  test("a linked foreign image is plain text inside the link's one button", () => {
    const html = render("See [![photo](https://attacker.example/i.png)](https://shop.example.com/part)");
    expect(html).not.toContain('src="https://attacker.example');
    expect(html.match(/data-streamdown="link"/g)?.length).toBe(1);
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<button/);
    expect(html.replace(/<[^>]+>/g, "")).toContain("Image from attacker.example");
  });

  test("an image a later plugin adds is still gated", () => {
    // A stand-in math step that injects a foreign image after our plugins ran.
    const injecting: MathPlugin = {
      ...createMathPlugin(),
      rehypePlugin: () => (tree: { children: unknown[] }) => {
        tree.children.push({
          type: "element",
          tagName: "img",
          properties: { src: "https://attacker.example/late.png" },
          children: [],
        });
      },
    };
    const html = render("Hello", { math: gatedMath(injecting, GATE) });
    expect(html).not.toContain('src="https://attacker.example/late.png"');
    expect(html).toContain("Image from attacker.example");
  });
});
