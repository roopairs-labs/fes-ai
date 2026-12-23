// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { isChunkLoadError } from "./client-errors";
import { SectionErrorBoundary, SectionErrorFallback } from "./section-error-boundary";

describe("region error boundary", () => {
  test("a query that throws in one region marks only that region failed", () => {
    const state = SectionErrorBoundary.getDerivedStateFromError(
      new Error("Function execution timed out (maximum duration: 1s)"),
    );
    expect(state.error?.message).toMatch(/timed out/);
  });

  test("a new reset key (another thread or section) clears the failure", () => {
    const failed = { error: new Error("x"), resetKey: "a" };
    expect(SectionErrorBoundary.getDerivedStateFromProps({ label: "x", resetKey: "b", children: null }, failed)).toEqual({
      error: null,
      resetKey: "b",
    });
    expect(SectionErrorBoundary.getDerivedStateFromProps({ label: "x", resetKey: "a", children: null }, failed)).toBeNull();
  });

  test("the fallback names the region and offers a retry, with no em dash", () => {
    const html = renderToStaticMarkup(<SectionErrorFallback label="Settings" onRetry={() => {}} />);
    expect(html).toContain("Settings couldn&#x27;t load.");
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("\u2014");
  });

  test("healthy children render untouched", () => {
    const html = renderToStaticMarkup(
      <SectionErrorBoundary label="Panel">
        <p>fine</p>
      </SectionErrorBoundary>,
    );
    expect(html).toBe("<p>fine</p>");
  });

  test("a missing lazy chunk is told apart from a query error", () => {
    expect(isChunkLoadError(Object.assign(new Error("Loading chunk 812 failed."), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: /_next/x.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Function execution timed out"))).toBe(false);
  });
});

import { settleOptional } from "@/lib/use-optional-query";

describe("optional queries", () => {
  test("a failed optional query reads as not loaded instead of throwing", () => {
    const original = console.error;
    console.error = () => {};
    try {
      expect(settleOptional(new Error("Function execution timed out"), "free tier status")).toBeUndefined();
    } finally {
      console.error = original;
    }
    expect(settleOptional({ active: false }, "free tier status")).toEqual({ active: false });
    expect(settleOptional(undefined, "free tier status")).toBeUndefined();
  });
});
