// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import type { ModelKeySettings } from "@whirl/backend/convex/modelKeys/manage";

import { modelKeyNeedsPerson } from "./model-key";

type Status = NonNullable<ModelKeySettings["key"]>["status"];

/* The key card is folded away, so it has to come out by itself exactly when
   chat can't do what the person expects without it. */
const CASES: { key: Status | null; sharedKey: boolean; needsPerson: boolean }[] = [
  { key: null, sharedKey: true, needsPerson: false },
  { key: null, sharedKey: false, needsPerson: true },
  { key: "valid", sharedKey: true, needsPerson: false },
  { key: "valid", sharedKey: false, needsPerson: false },
  { key: "invalid", sharedKey: true, needsPerson: true },
  { key: "invalid", sharedKey: false, needsPerson: true },
  { key: "unverified", sharedKey: true, needsPerson: true },
  { key: "unverified", sharedKey: false, needsPerson: true },
];

for (const { key, sharedKey, needsPerson } of CASES) {
  const saved = key ? `a key that is ${key}` : "no key";
  const shared = sharedKey ? "a shared key" : "no shared key";
  test(`${saved} with ${shared}: ${needsPerson ? "opens" : "stays closed"}`, () => {
    expect(
      modelKeyNeedsPerson({
        key: key && { provider: "openrouter", last4: "7Q2x", status: key, createdAt: 0 },
        providers: ["openrouter"],
        deploymentKey: sharedKey,
        canStore: true,
      }),
    ).toBe(needsPerson);
  });
}
