// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { FesMapView } from "@/components/thread/fes/map/map-view";
import {
  autoOpenMapPanel,
  autoOpenStreamingDocument,
  autoOpenStreamingHtml,
  closeArtifactPanel,
  holdArtifactPanel,
  openCompanyPanel,
  useArtifactPanel,
} from "./artifact-panel";

let showing: string | undefined;
function Panel() {
  const { target } = useArtifactPanel();
  useEffect(() => {
    showing = target?.kind;
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
let root: Root;

beforeAll(() => Object.assign(page, { window: { HTMLIFrameElement: class {} }, IS_REACT_ACT_ENVIRONMENT: true }));
beforeEach(() => {
  root = createRoot(container);
  act(() => root.render(<Panel />));
  act(() => openCompanyPanel("bay-cold-service"));
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  closeArtifactPanel();
  Object.assign(page, realPage);
});

const mapOf = (id: string): FesMapView => ({ id, heading: "Near 94538", origin: null, companies: [] });

describe.each([
  ["a new search's map", "map", (id: string) => autoOpenMapPanel(mapOf(id))],
  ["a document being written", "document", autoOpenStreamingDocument],
  ["a page being written", "html", autoOpenStreamingHtml],
])("%s", (_what: string, kind: string, arrives: (id: string) => void) => {
  test("opens by itself, once", () => {
    act(() => arrives(`${kind}-1`));
    expect(showing).toBe(kind);
    act(() => openCompanyPanel("bay-cold-service"));
    act(() => arrives(`${kind}-1`));
    expect(showing).toBe("company");
  });

  test("stays closed when it comes in while a form is open, and the next one opens again", () => {
    const release = holdArtifactPanel();
    act(() => arrives(`${kind}-2`));
    expect(showing).toBe("company");
    release();
    act(() => arrives(`${kind}-2`));
    expect(showing).toBe("company");
    act(() => arrives(`${kind}-3`));
    expect(showing).toBe(kind);
  });
});
