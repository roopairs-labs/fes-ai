// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ReactElement } from "react";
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

/* Review: a failing toolbar, suggestion row or dialog host rendered nothing
   at all (variant "silent"), so the control just vanished. User controls get
   a small "Couldn't load. Retry" chip instead. There is no DOM in this test
   runner, so the boundary's lifecycle is driven by hand: render, catch,
   derive the error state, render the fallback, press Retry, render again. */
describe("compact fallback for user controls", () => {
  type Boundary = InstanceType<typeof SectionErrorBoundary>;

  function drive(boundary: Boundary) {
    boundary.setState = ((update: Partial<Boundary["state"]>) => {
      boundary.state = { ...boundary.state, ...update };
    }) as Boundary["setState"];
    const render = () => renderToStaticMarkup(boundary.render() as ReactElement);
    return {
      render,
      renderCatching: () => {
        try {
          return render();
        } catch (error) {
          boundary.state = { ...boundary.state, ...SectionErrorBoundary.getDerivedStateFromError(error) };
          return render();
        }
      },
    };
  }

  test("a control that throws once shows Couldn't load. Retry, and Retry brings it back", () => {
    let failures = 1;
    function FlakyToolbar() {
      if (failures-- > 0) throw new Error("Function execution timed out (maximum duration: 1s)");
      return <button type="button">Share</button>;
    }
    const boundary = new SectionErrorBoundary({
      label: "Thread toolbar",
      variant: "compact",
      children: <FlakyToolbar />,
    });
    const { render, renderCatching } = drive(boundary);

    const fallback = renderCatching();
    expect(fallback).not.toBe("");
    expect(fallback).toContain("Couldn&#x27;t load.");
    expect(fallback).toContain("Retry");
    expect(fallback).toContain('role="alert"');
    expect(fallback).toContain("Thread toolbar");
    expect(fallback).not.toContain("\u2014");

    const element = boundary.render() as ReactElement<{ onRetry: () => void }>;
    element.props.onRetry();
    expect(render()).toBe('<button type="button">Share</button>');
  });

  test("no user control sits behind a silent boundary", () => {
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const silentLabels = (source: string) =>
      [...source.matchAll(/<SectionErrorBoundary\s+label="([^"]+)"\s+variant="silent"/g)].map((m) => m[1]);
    expect(silentLabels(read("chat-view.tsx"))).toEqual(["Prefetch"]);
    // The usage banner is a notice, the janitor and watchers draw nothing to click.
    expect(silentLabels(read("app-shell.tsx"))).toEqual(["Status", "Incognito cleanup", "Notices"]);
  });
});
