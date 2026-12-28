// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { blockedImageSpec, readImageAttr, renderedDocumentImageSrc } from "./gated-image";

/* A blocked document image renders as a placeholder that loads nothing, and
   the placeholder carries src, alt and title so copy and paste restores the
   image node (and its markdown) unchanged. */

const ORIGINS = ["https://ai.fes.directory"];

/** A stand-in for the pasted element, built from the rendered spec. */
function elementFrom([, attrs]: [string, Record<string, string>, string]) {
  return {
    hasAttribute: (name: string) => name in attrs,
    getAttribute: (name: string) => attrs[name] ?? null,
  };
}

describe("blocked document images", () => {
  test("our own image renders as an image", () => {
    expect(blockedImageSpec({ src: "https://ai.fes.directory/a.png" }, ORIGINS)).toBeNull();
  });

  test("a foreign image renders as a placeholder and pastes back whole", () => {
    const spec = blockedImageSpec(
      { src: "https://attacker.example/p.png?q=1", alt: "Coil", title: "Condenser coil" },
      ORIGINS,
    );
    expect(spec).not.toBeNull();
    const [tag, attrs, label] = spec!;
    expect(tag).toBe("span");
    expect(label).toBe("Image from attacker.example");
    expect(attrs.src).toBeUndefined();
    expect(attrs.title).toBe("https://attacker.example/p.png?q=1");
    const pasted = elementFrom(spec!);
    expect(readImageAttr(pasted, "src")).toBe("https://attacker.example/p.png?q=1");
    expect(readImageAttr(pasted, "alt")).toBe("Coil");
    // The tooltip is the address; the image's own title comes back from data-title.
    expect(readImageAttr(pasted, "title")).toBe("Condenser coil");
  });

  test("a data: image keeps its src for the round trip but shows no address", () => {
    const spec = blockedImageSpec({ src: "data:image/png;base64,AAAA", alt: "x" }, ORIGINS)!;
    expect(spec[2]).toBe("Image not shown");
    expect(spec[1].title).toBeUndefined();
    expect(readImageAttr(elementFrom(spec), "src")).toBe("data:image/png;base64,AAAA");
  });

  test("a real <img> still reads its own attributes", () => {
    const img = {
      hasAttribute: (name: string) => name === "src" || name === "alt",
      getAttribute: (name: string) =>
        ({ src: "https://ai.fes.directory/a.png", alt: "Logo" })[name] ?? null,
    };
    expect(readImageAttr(img, "src")).toBe("https://ai.fes.directory/a.png");
    expect(readImageAttr(img, "alt")).toBe("Logo");
  });
});

describe("saved document addresses", () => {
  const origin = "https://our-app.convex.cloud";
  const id = "f3166d7f-10a4-43d0-a987-2edd9cab71dd";
  const url = `${origin}/api/storage/${id}`;
  const origins = [...ORIGINS, `${origin}/api/storage/`];

  test("only the rendered src drops a colon on our storage URL", () => {
    expect(renderedDocumentImageSrc(`${url}:`, origins)).toBe(url);
  });

  test.each([
    url,
    `${url}::`,
    `${url}?size=1:`,
    `${url}#:`,
    `${url}/:`,
    `https://other-app.convex.cloud/api/storage/${id}:`,
    `${ORIGINS[0]}/api/storage/${id}:`,
    `${origin}/cdn/${id}:`,
    `${origin}/api/storage/not-a-storage-id:`,
  ])("does not change %s", (src: string) => {
    expect(renderedDocumentImageSrc(src, origins)).toBe(src);
  });
});
