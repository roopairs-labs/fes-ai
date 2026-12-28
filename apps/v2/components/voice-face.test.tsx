// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { VoiceStatus } from "@/lib/use-voice-input";

let active = false;
/* Copied before mocking: a mock replaces what the live module object holds. */
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
  usePathname: () => (active ? "/" : navigation.usePathname()),
}));

/** What each button on the face does. */
const presses = new Map<string, () => void>();
const squish = { ...(await import("./squish-button")) };
mock.module("./squish-button", () => ({
  ...squish,
  SquishButton: (props: ComponentProps<typeof squish.SquishButton>) => {
    if (active) presses.set(String(props.children), props.onClick as () => void);
    return <squish.SquishButton {...props} />;
  },
}));

const { VoiceFace } = await import("./voice-face");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

const noop = () => {};
const face = (status: VoiceStatus, cancel = noop) =>
  renderToStaticMarkup(
    <VoiceFace
      voice={{
        status,
        error: "What went wrong.",
        elapsedMs: 0,
        analyserRef: { current: null },
        start: noop,
        grant: noop,
        stop: noop,
        cancel,
      }}
    />,
  );

test.each([
  { status: "key", offered: ["Open Settings"], missing: ["Try again"] },
  { status: "error", offered: ["Try again"], missing: ["Open Settings"] },
  { status: "denied", offered: [], missing: ["Try again", "Open Settings"] },
] as const)("$status: the message, Close, and only a way out that can work", ({ status, offered, missing }: {
  status: VoiceStatus;
  offered: readonly string[];
  missing: readonly string[];
}) => {
  const html = face(status);
  for (const text of ["What went wrong.", "Close", ...offered]) expect(html).toContain(text);
  for (const text of missing) expect(html).not.toContain(text);
});

test("Open Settings puts the message bar back and goes to the key itself", () => {
  const done: string[] = [];
  face("key", () => done.push("cancelled"));
  const globals = globalThis as { window?: unknown };
  globals.window = {
    location: { pathname: "/" },
    history: { pushState: (_state: null, _title: string, url: string) => done.push(url) },
  };
  presses.get("Open Settings")?.();
  delete globals.window;
  expect(done).toEqual(["cancelled", "/settings/models#openrouter-key"]);
});
