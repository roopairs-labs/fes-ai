/* The page side of the diagram harness: the real MermaidDiagram component,
   mounted alone. Bundled by server.ts. */

import { createRoot, type Root } from "react-dom/client";

import { MermaidDiagram } from "@/components/thread/mermaid-diagram";
import { renderMermaidInFrame } from "@/lib/mermaid-sandbox";

declare global {
  interface Window {
    harness: {
      /** Mounts one MermaidDiagram per code, replacing what was there. */
      show(codes: string[], options?: { incomplete?: boolean }): void;
      /** Straight to the frame, past the source check the component runs. */
      renderUnchecked(code: string, dark: boolean): Promise<string | null>;
    };
  }
}

let root: Root | null = null;

window.harness = {
  show(codes, options = {}) {
    root ??= createRoot(document.getElementById("root")!);
    root.render(
      <>
        {codes.map((code, index) => (
          <section key={index} data-diagram={index}>
            <MermaidDiagram code={code} language="mermaid" isIncomplete={options.incomplete ?? false} />
          </section>
        ))}
      </>,
    );
  },
  renderUnchecked: renderMermaidInFrame,
};
