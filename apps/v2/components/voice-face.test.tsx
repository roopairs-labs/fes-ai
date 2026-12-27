// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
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

const { VoiceFace } = await import("./voice-face");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

const noop = () => {};
const face = (status: VoiceStatus) =>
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
        cancel: noop,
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
