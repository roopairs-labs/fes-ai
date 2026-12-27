"use client";

import { useState, type ComponentProps, type MouseEvent } from "react";

import { LinkSafetyDialog } from "./link-safety-dialog";

type AnyLink = HTMLAnchorElement | SVGAElement;

/** The full address a link leads to. A link in an SVG keeps it in an object. */
function addressOf(link: AnyLink): string | null {
  const href = typeof link.href === "string" ? link.href : link.href.baseVal;
  return URL.canParse(href, document.baseURI)
    ? new URL(href, document.baseURI).href
    : null;
}

/** A div whose links ask before they open, like the links in a reply. For
 *  content that draws its own `<a>` elements: a document, a diagram. */
export function LinkGuard(props: ComponentProps<"div">) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");

  const ask = (event: MouseEvent<HTMLDivElement>) => {
    // The right button opens the browser's own menu.
    if (event.button === 2 || !(event.target instanceof Element)) return;
    const link = event.target.closest<AnyLink>("a[*|href]");
    if (!link) {
      // A copy (<use>) of a link leads nowhere.
      if (event.target.closest("use")) event.preventDefault();
      return;
    }
    event.preventDefault();
    // Dragging over a link's words in a document you edit selects them. A Ctrl
    // or Cmd click selects its paragraph too, but it's meant for the link.
    const editing = link instanceof HTMLElement && link.isContentEditable;
    if (editing && !event.ctrlKey && !event.metaKey && !getSelection()?.isCollapsed) return;
    const address = addressOf(link);
    if (!address) return;
    setUrl(address);
    setOpen(true);
  };

  return (
    <>
      <div {...props} onClickCapture={ask} onAuxClickCapture={ask} />
      <LinkSafetyDialog
        url={url}
        isOpen={open}
        onClose={() => setOpen(false)}
        onConfirm={() => window.open(url, "_blank", "noreferrer")}
      />
    </>
  );
}
