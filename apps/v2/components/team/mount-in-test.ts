import { act, type ReactNode } from "react";

/* Runs a component for real in a test, effects and timers included. There's no
   browser here and no DOM library, so this is the little of a page that React
   needs to put a component on it and keep it up to date. */

const ELEMENT = 1;
const TEXT = 3;
const DOCUMENT = 9;

class PageNode {
  childNodes: PageNode[] = [];
  parentNode: PageNode | null = null;
  style = {};
  private listeners = new Map<string, (event: object) => void>();
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    public nodeValue = "",
  ) {}
  get ownerDocument() {
    return page;
  }
  get tagName() {
    return this.nodeName;
  }
  get children() {
    return this.childNodes.filter((node) => node.nodeType === ELEMENT);
  }
  /** What React reads from a select. */
  get options() {
    return this.children;
  }
  contains(node: PageNode): boolean {
    return node === this || this.childNodes.some((child) => child.contains(node));
  }
  get textContent(): string {
    return this.nodeValue || this.childNodes.map((node) => node.textContent).join(" ");
  }
  set textContent(text: string) {
    this.childNodes = text ? [page.createTextNode(text)] : [];
  }
  insertBefore(node: PageNode, next: PageNode | null) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node);
    node.parentNode = this;
  }
  appendChild(node: PageNode) {
    this.insertBefore(node, null);
  }
  removeChild(node: PageNode) {
    this.childNodes = this.childNodes.filter((child) => child !== node);
  }
  submit(target: PageNode = this) {
    this.listeners.get("submit")?.({ type: "submit", target, preventDefault() {} });
    this.parentNode?.submit(target);
  }
  press(target: PageNode = this) {
    this.listeners.get("click")?.({ type: "click", target, button: 0 });
    this.parentNode?.press(target);
  }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(type: string, listener: (event: object) => void, capture?: unknown) {
    if (capture === false) this.listeners.set(type, listener);
  }
  /** Everything around it hears about it too, as in a browser. */
  focus(target: PageNode = this) {
    focused = target;
    this.listeners.get("focusin")?.({ type: "focusin", target });
    this.parentNode?.focus(target);
  }
  /** The innermost element with this text in it. */
  find(text: string): PageNode | undefined {
    if (this.nodeType !== ELEMENT || !this.textContent.includes(text)) return undefined;
    return this.childNodes.map((node) => node.find(text)).find(Boolean) ?? this;
  }
}

let focused: PageNode | null = null;

const page = {
  nodeType: DOCUMENT,
  body: new PageNode(ELEMENT, "BODY"),
  /** What had the focus loses it when it leaves the page, as in a browser. */
  get activeElement(): PageNode {
    return focused && this.body.contains(focused) ? focused : this.body;
  },
  addEventListener() {},
  removeEventListener() {},
  createElement: (name: string) => new PageNode(ELEMENT, name.toUpperCase()),
  createElementNS: (_: string, name: string) => new PageNode(ELEMENT, name),
  createTextNode: (text: string) => new PageNode(TEXT, "#text", text),
};

const GLOBALS = {
  window: globalThis,
  document: page,
  HTMLElement: PageNode,
  HTMLIFrameElement: class {},
  IS_REACT_ACT_ENVIRONMENT: true,
};

const plain = (node: PageNode) => node.textContent.replace(/\s+/g, " ").trim();

export async function mountInTest(element: ReactNode, address = "/") {
  const location = new URL(address, "https://fes.test");
  const history = {
    replaceState(_state: unknown, _title: string, next: string) {
      location.href = new URL(next, location).href;
    },
  };
  const globals = { ...GLOBALS, location, history };
  Object.assign(globalThis, globals);
  /* What a page listens for on the window goes with the page. */
  const { addEventListener } = globalThis;
  const added: Parameters<typeof removeEventListener>[] = [];
  globalThis.addEventListener = (...listener: Parameters<typeof removeEventListener>) => {
    added.push(listener);
    addEventListener(...listener);
  };
  focused = null;
  const { createRoot } = await import("react-dom/client");
  const container = page.createElement("div");
  page.body.childNodes = [container];
  container.parentNode = page.body;
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element));
  return {
    text: () => plain(container),
    address: () => location.pathname + location.search + location.hash,
    focus: (text: string) => act(async () => container.find(text)?.focus()),
    /** The text of whatever has the focus. */
    focused: () => (page.activeElement === page.body ? null : plain(page.activeElement)),
    /** Leaves nothing with the focus, as pressing an empty part of the page does. */
    blur() {
      focused = null;
    },
    render: (next: ReactNode) => act(async () => root.render(next)),
    /** Presses what this text is in, without giving it the focus, as Safari does. */
    press: (text: string) => act(async () => container.find(text)?.press()),
    /** Sends the form this text is in, as its button would. */
    submit: (text: string) => act(async () => container.find(text)?.submit()),
    async unmount() {
      await act(async () => root.unmount());
      globalThis.addEventListener = addEventListener;
      for (const listener of added) removeEventListener(...listener);
      for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name);
    },
  };
}
