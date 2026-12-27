// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { createMapCamera } from "./map-camera";
import type { MapPin } from "./map-pins";

const pin = (slug: string): MapPin => ({ slug, name: slug, index: 1, point: { lng: -122, lat: 37 } });
const a = pin("a");
const b = pin("b");
const c = pin("c");

describe("who steers the results map", () => {
  test("it frames every pin until the person moves it", () => {
    const camera = createMapCamera();
    expect(camera.framesAll([a, b])).toBe(true);
    camera.moved();
    expect(camera.framesAll([a, b, c])).toBe(false);
  });

  test("a picked row with no location leaves every other pin framed", () => {
    const camera = createMapCamera();
    camera.setPick("not-mapped");
    expect(camera.takePick([a, b])).toBeNull();
    expect(camera.framesAll([a, b])).toBe(true);
  });

  test("a picked row gets the camera once, however many pins land later", () => {
    const camera = createMapCamera();
    camera.setPick("a");
    expect(camera.framesAll([a])).toBe(false);
    expect(camera.takePick([a])).toBe(a);
    expect(camera.takePick([a, b])).toBeNull();
    expect(camera.framesAll([a, b, c])).toBe(false);
  });

  test("a picked row whose location is still loading is shown when it lands", () => {
    const camera = createMapCamera();
    camera.setPick("b");
    expect(camera.takePick([a])).toBeNull();
    expect(camera.framesAll([a])).toBe(true);
    expect(camera.takePick([a, b])).toBe(b);
  });

  test("moving the map while that location loads cancels the trip", () => {
    const camera = createMapCamera();
    camera.setPick("b");
    camera.moved();
    expect(camera.takePick([a, b])).toBeNull();
    expect(camera.framesAll([a, b])).toBe(false);
  });

  test("the next pick gets the camera again, even after the person moved the map", () => {
    const camera = createMapCamera();
    camera.setPick("a");
    camera.takePick([a, b]);
    camera.moved();
    camera.setPick("b");
    expect(camera.takePick([a, b])).toBe(b);
  });
});
