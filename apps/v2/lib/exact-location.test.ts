// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { saveExactLocation, type Spot } from "./exact-location";

const SAN_DIEGO: Spot = { latitude: 32.7157, longitude: -117.1611 };

/** A browser that knows where it is, or that answers with one of its three error codes. */
function browser(answer: Spot | { code: number }): Pick<Geolocation, "getCurrentPosition"> {
  return {
    getCurrentPosition: (found, failed) => {
      if ("code" in answer) failed?.(answer as GeolocationPositionError);
      else found({ coords: { ...answer, accuracy: 20 } } as GeolocationPosition);
    },
  };
}

describe("saving the exact location", () => {
  test("saves the spot the browser gives, and has nothing to report", async () => {
    const saved: Spot[] = [];
    const problem = await saveExactLocation(browser(SAN_DIEGO), async (spot) => saved.push(spot));

    expect(problem).toBeNull();
    expect(saved).toEqual([SAN_DIEGO]);
  });

  test.each([
    [1, "Allow location for this site, then try again."],
    [2, "Couldn't find your location. Try again."],
    [3, "Couldn't find your location. Try again."],
  ])("browser error %d is said in words, and nothing is saved", async (code: number, words: string) => {
    let saves = 0;
    const problem = await saveExactLocation(browser({ code }), async () => {
      saves += 1;
    });

    expect(problem).toBe(words);
    expect(saves).toBe(0);
  });

  test("a save that fails is said in words", async () => {
    const problem = await saveExactLocation(browser(SAN_DIEGO), () => Promise.reject(new Error("offline")));

    expect(problem).toBe("Couldn't save your location. Try again.");
  });
});
