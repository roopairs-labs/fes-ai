// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ModelKeySettings } from "@whirl/backend/convex/modelKeys/manage";

let active = false;
let settings: ModelKeySettings;

const modelKey = { ...(await import("@/lib/model-key")) };
mock.module("@/lib/model-key", () => ({
  ...modelKey,
  useModelKey: () => (active ? { settings } : modelKey.useModelKey()),
}));
const { ModelKeyCard } = await import("./model-key-card");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

const card = (canStore: boolean) => {
  settings = { key: { last4: "0001", status: "valid", provider: "openrouter", createdAt: 1 }, providers: ["openrouter"], deploymentKey: true, canStore };
  return renderToStaticMarkup(<ModelKeyCard provider="openrouter" inputRef={createRef()} />);
};

test("a working key can be replaced only where a new one can be saved", () => {
  expect(card(true)).toContain("Replace OpenRouter key");
  expect(card(false)).not.toContain("Replace OpenRouter key");
  expect(card(false)).toContain("Remove OpenRouter key");
});
