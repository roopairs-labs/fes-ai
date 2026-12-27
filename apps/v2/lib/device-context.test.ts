// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { keepDeviceContextReported, readDeviceContext, type DeviceContext } from "./device-context";

/** A page whose tab the test can hide and bring back. */
function fakePage() {
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
  });
  const show = (state: DocumentVisibilityState) => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  return { page, show };
}

const LA: DeviceContext = { timeZone: "America/Los_Angeles", locale: "en-US" };
const NY: DeviceContext = { timeZone: "America/New_York", locale: "en-US" };

/** Starts reporting, with the device and the server's answer under the test's control. */
function start(device: DeviceContext | null, answer: () => Promise<unknown> = async () => null) {
  const { page, show } = fakePage();
  const sent: DeviceContext[] = [];
  const state = { device };
  const stop = keepDeviceContextReported(
    (next) => {
      sent.push(next);
      return answer();
    },
    { page, read: () => state.device },
  );
  return { sent, show, state, stop };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the device's timezone", () => {
  test("is read from the browser", () => {
    expect(readDeviceContext()?.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  test("is reported on load", () => {
    expect(start(LA).sent).toEqual([LA]);
  });

  test("is not reported again when the tab comes back unchanged", async () => {
    const { sent, show } = start(LA);
    await settle();
    show("hidden");
    show("visible");
    expect(sent).toEqual([LA]);
  });

  test("is reported again when the tab comes back in a new timezone", async () => {
    const { sent, show, state } = start(LA);
    await settle();
    show("hidden");
    state.device = NY;
    show("visible");
    expect(sent).toEqual([LA, NY]);
  });

  test("a failed report is tried again when the tab comes back", async () => {
    const { sent, show } = start(LA, async () => {
      throw new Error("offline");
    });
    await settle();
    show("hidden");
    show("visible");
    expect(sent).toEqual([LA, LA]);
  });

  test("nothing is sent when the browser gives no timezone", () => {
    expect(start(null).sent).toEqual([]);
  });

  test("stopping removes the listener", async () => {
    const { sent, show, state, stop } = start(LA);
    await settle();
    stop();
    state.device = NY;
    show("visible");
    expect(sent).toEqual([LA]);
  });
});
