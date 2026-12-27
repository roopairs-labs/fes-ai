// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { firstPartyImageOrigins, imageDecision, rehypeImageGate } from "./image-safety";

/* Markdown images load on render, so only our own origins may load. Every
   other source is a placeholder that fetches nothing. */

const ORIGINS = firstPartyImageOrigins({
  app: "https://ai.fes.directory",
  cloud: "https://happy-otter-123.convex.cloud",
});

describe("allowed origins", () => {
  test("the app, and the files Convex stores", () => {
    expect(ORIGINS).toEqual(["https://ai.fes.directory", "https://happy-otter-123.convex.cloud/api/storage/"]);
  });
  test("only the app while there is no Convex address", () => {
    expect(firstPartyImageOrigins({ app: "https://ai.fes.directory" })).toEqual(["https://ai.fes.directory"]);
  });
});

describe("imageDecision", () => {
  for (const src of [
    "https://ai.fes.directory/brand/logo.png",
    "/brand/logo.png",
    "https://happy-otter-123.convex.cloud/api/storage/abc123",
  ]) {
    test(`allowed: ${src}`, () => {
      expect(imageDecision(src, ORIGINS).allowed).toBe(true);
    });
  }

  const blocked: [string, string | null][] = [
    ["https://attacker.example/?q=secret%20chat", "Image from attacker.example"],
    ["http://ai.fes.directory/logo.png", "Image from ai.fes.directory"],
    ["//attacker.example/p.gif", "Image from attacker.example"],
    ["https://ai.fes.directory.attacker.example/p.gif", "Image from ai.fes.directory.attacker.example"],
    ["https://ai.fes.directory@attacker.example/p.gif", "Image from attacker.example"],
    ["https://evil-otter.convex.cloud/api/storage/x", "Image from evil-otter.convex.cloud"],
    ["https://happy-otter-123.convex.cloud/files/abc", "Image from happy-otter-123.convex.cloud"],
    ["https://happy-otter-123.convex.cloud/api/storage/../abc", "Image from happy-otter-123.convex.cloud"],
    ["https://happy-otter-123.convex.site/files/abc", "Image from happy-otter-123.convex.site"],
    ["https://ai.fes.directory:8443/p.gif", "Image from ai.fes.directory"],
    ["data:image/png;base64,iVBORw0KGgo=", null],
    ["blob:https://ai.fes.directory/123", null],
    ["javascript:alert(1)", null],
    ["", null],
  ];
  for (const [src, label] of blocked) {
    test(`blocked: ${src || "(empty)"}`, () => {
      const decision = imageDecision(src, ORIGINS);
      expect(decision.allowed).toBe(false);
      if (decision.allowed) return;
      expect(decision.label).toBe(label ?? "Image not shown");
      expect(decision.href === null).toBe(label === null);
    });
  }

  test("a non-string source is blocked", () => {
    expect(imageDecision(undefined, ORIGINS).allowed).toBe(false);
    expect(imageDecision(42, ORIGINS).allowed).toBe(false);
  });
});

describe("rehypeImageGate inside a link", () => {
  test("a foreign image under <a> becomes plain text, not a second link", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://shop.example.com" },
          children: [{ type: "element", tagName: "img", properties: { src: "https://attacker.example/i.png" } }],
        },
      ],
    };
    rehypeImageGate({ allowedOrigins: ORIGINS })(tree);
    expect(tree.children[0].children[0]).toEqual({
      type: "element",
      tagName: "span",
      properties: { dataBlockedImage: "" },
      children: [{ type: "text", value: "Image from attacker.example" }],
    });
  });
});

describe("rehypeImageGate", () => {
  type Node = {
    type: string;
    tagName?: string;
    properties?: Record<string, unknown>;
    children?: Node[];
    value?: string;
  };
  const img = (src: string): Node => ({ type: "element", tagName: "img", properties: { src } });

  test("rewrites foreign images, keeps ours, drops <source>", () => {
    const tree: Node = {
      type: "root",
      children: [
        { type: "element", tagName: "p", children: [img("https://attacker.example/?q=x")] },
        img("https://ai.fes.directory/a.png"),
        img("data:image/png;base64,AAAA"),
        {
          type: "element",
          tagName: "picture",
          children: [
            { type: "element", tagName: "source", properties: { srcSet: "https://attacker.example/s" } },
            img("https://ai.fes.directory/b.png"),
          ],
        },
      ],
    };
    rehypeImageGate({ allowedOrigins: ORIGINS })(tree);
    const [p, ours, data, picture] = tree.children!;
    expect(p.children![0]).toEqual({
      type: "element",
      tagName: "a",
      properties: { href: "https://attacker.example/?q=x", dataBlockedImage: "" },
      children: [{ type: "text", value: "Image from attacker.example" }],
    });
    expect(ours.tagName).toBe("img");
    expect(data.tagName).toBe("span");
    expect(data.children![0].value).toBe("Image not shown");
    expect(picture.children!.map((c) => c.tagName)).toEqual(["img"]);
    expect(JSON.stringify(tree)).not.toContain('"tagName":"img","properties":{"src":"https://attacker');
  });
});
