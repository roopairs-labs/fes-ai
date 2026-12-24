// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { reviewQty } from "./store-search";
import {
  findPurchaseRequests,
  ordersHref,
  parseQuantity,
} from "./purchase-request";

const HD =
  "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212";
const HD_CANON = HD;

function params(href: string) {
  expect(href.startsWith("/orders#")).toBe(true);
  return new URLSearchParams(href.slice("/orders#".length));
}

describe("the headline ask", () => {
  test("buy two of these <Home Depot link>", () => {
    const [request, ...rest] = findPurchaseRequests(`buy two of these ${HD}`);
    expect(rest).toHaveLength(0);
    expect(request.qty).toBe(2);
    expect(request.vendorLabel).toBe("Home Depot");
    const p = params(request.href);
    expect(p.get("url")).toBe(HD_CANON);
    expect(p.get("qty")).toBe("2");
    expect(p.get("title")).toBe("Milwaukee M18 FUEL Hammer Drill 2904 22");
    expect([...p.keys()]).toEqual(["url", "qty", "title"]);
  });

  test("tracking is stripped from the prefilled url", () => {
    const [request] = findPurchaseRequests(
      `please order 3 of these ${HD}?MERCH=REC-_-abc&cm_mmc=x#reviews.`,
    );
    expect(params(request.href).get("url")).toBe(HD_CANON);
    expect(request.href).not.toContain("MERCH");
    expect(request.qty).toBe(3);
  });
});

describe("quantities", () => {
  const cases: [string, number | null][] = [
    ["buy two of these", 2],
    ["order 4 of these", 4],
    ["get me three", 3],
    ["grab a couple of these", 2],
    ["need a dozen of them", 12],
    ["half a dozen of these please", 6],
    ["qty: 5", 5],
    ["quantity 10", 10],
    ["x3 please", 3],
    ["2x of these", 2],
    ["buy a drill", 1],
    ["buy this", null],
    ["is this compatible", null],
    ["2x4 lumber", null],
  ];
  for (const [text, qty] of cases) {
    test(text, () => expect(parseQuantity(text)).toBe(qty));
  }

  test("digits inside the link never count", () => {
    expect(parseQuantity(`buy this ${HD}`)).toBeNull();
    expect(findPurchaseRequests(`buy this ${HD}`)[0].qty).toBe(1);
  });

  test("out-of-range quantities fall back to 1 for review in Orders", () => {
    expect(findPurchaseRequests(`order 500 of these ${HD}`)[0].qty).toBe(500);
    expect(findPurchaseRequests(`order 5000 of these ${HD}`)[0].qty).toBe(1);
    expect(findPurchaseRequests(`order 0 of these ${HD}`)[0].qty).toBe(1);
  });
});

describe("vendors", () => {
  test("Lowe's, Amazon and Grainger links canonicalize", () => {
    const requests = findPurchaseRequests(
      [
        "buy these:",
        "https://www.lowes.com/pd/DEWALT-Drill/1000580213?x=1",
        "https://amazon.com/Filter/dp/b07zpkbl9v/ref=sr_1_3?tag=aff-20",
        "https://www.grainger.com/product/DAYTON-Motor-4M206",
      ].join("\n"),
    );
    expect(requests.map((r) => params(r.href).get("url"))).toEqual([
      "https://www.lowes.com/pd/DEWALT-Drill/1000580213",
      "https://www.amazon.com/dp/B07ZPKBL9V",
      "https://www.grainger.com/product/DAYTON-Motor-4M206",
    ]);
    expect(requests.map((r) => r.vendorLabel)).toEqual([
      "Lowe's",
      "Amazon",
      "Grainger",
    ]);
  });

  test("several products each start at qty 1", () => {
    const requests = findPurchaseRequests(
      `buy two of these ${HD} https://www.amazon.com/dp/B07ZPKBL9V`,
    );
    expect(requests.map((r) => r.qty)).toEqual([1, 1]);
  });

  test("duplicates collapse and the list caps at three", () => {
    const many = [
      HD,
      `${HD}?a=1`,
      "https://www.homedepot.com/p/111111111",
      "https://www.homedepot.com/p/222222222",
      "https://www.homedepot.com/p/333333333",
    ].join(" ");
    expect(findPurchaseRequests(`buy ${many}`)).toHaveLength(3);
  });

  test("links in parentheses or markdown still parse", () => {
    expect(findPurchaseRequests(`buy one (${HD})`)).toHaveLength(1);
    expect(findPurchaseRequests(`buy one [drill](${HD})`)).toHaveLength(1);
  });
});

describe("no link", () => {
  const none: [string, string][] = [
    ["a question, not a purchase", `does this fit a Carrier 48TC? ${HD}`],
    ["need to know", `I need to know the voltage ${HD}`],
    ["get a replacement? (weak article only)", `can I get a replacement for ${HD}`],
    ["in order to", `in order to fix it, is this right? ${HD}`],
    ["Parts Town", "buy two https://www.partstown.com/carrier/p/HC41AE234"],
    ["search page", "buy two https://www.homedepot.com/s/drill"],
    ["lookalike host", "buy two https://www.homedepot.com.evil.io/p/x/317191212"],
    ["credentials", "buy two https://u:p@www.homedepot.com/p/x/317191212"],
    ["short link", "buy two https://amzn.to/3xYzAbC"],
    ["intent without a link", "buy two drills"],
    ["empty", ""],
  ];
  for (const [label, text] of none) {
    test(label, () => expect(findPurchaseRequests(text)).toEqual([]));
  }
});

test("ordersHref escapes through URLSearchParams", () => {
  const href = ordersHref({
    url: "https://www.amazon.com/dp/B07ZPKBL9V",
    qty: 2,
    title: "A & B = C",
  });
  expect(href).toBe(
    "/orders#url=https%3A%2F%2Fwww.amazon.com%2Fdp%2FB07ZPKBL9V&qty=2&title=A+%26+B+%3D+C",
  );
  expect(ordersHref({ url: "https://www.amazon.com/dp/B07ZPKBL9V", qty: 1 })).toBe(
    "/orders#url=https%3A%2F%2Fwww.amazon.com%2Fdp%2FB07ZPKBL9V&qty=1",
  );
});

test("two links for one retailer item keep the requested quantity and one review", () => {
  const requests = findPurchaseRequests("buy 3 https://homedepot.com/p/Drill/123456789 https://homedepot.com/p/123456789");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.qty).toBe(3);
});

describe("parts specifications are not order quantities", () => {
  for (const phrase of [
    "buy a 24-inch hose", "buy a 24-in. hose", "order 24 in. hose", "buy 24-in hose", "buy 24 in hose", "order 12 volt charger", "order 3/4 inch hose", "get a 45/5 capacitor",
    "buy 208V heater", "buy 20×30 filter", "buy 24 x 36 filters", "buy a 48\" hose", "order 1/2 HP motor",
    "buy 2.5 of these", "buy 1,200 of these", "order 10-12 of these", "order -3 of these",
    "order 3–5 of these", "qty: 2.5", "order 3 to 5 of these", "buy $25 of these",
  ]) {
    test(phrase, () => {
      expect(reviewQty(parseQuantity(phrase))).toBe(1);
      const [request] = findPurchaseRequests(`${phrase} ${HD}`);
      if (request) expect(request.qty).toBe(1);
    });
  }

  for (const rating of ["12V-battery", "12 V-battery", "100W/120V bulb", "100 W/120 V bulb", "100 W / 120 V bulb"]) {
    test(`electrical rating: ${rating}`, () => {
      const phrase = `buy ${rating}`;
      expect(reviewQty(parseQuantity(phrase))).toBe(1);
      expect(findPurchaseRequests(`${phrase} ${HD}`)[0].qty).toBe(1);
      expect(findPurchaseRequests(`buy 3 of these ${rating} ${HD}`)[0].qty).toBe(3);
    });
  }

  test("a separate explicit count still wins", () => {
    expect(parseQuantity("buy 2 24-inch hoses")).toBe(2);
    expect(parseQuantity("order 3 of these 1/2 HP motors")).toBe(3);
    expect(parseQuantity("buy a 24-inch hose, qty: 4")).toBe(4);
    expect(parseQuantity("order 2 of these, $12.75 each")).toBe(2);
    expect(parseQuantity("buy 2 V-belts")).toBe(2);
    expect(parseQuantity("buy 2 w/ case")).toBe(2);
    expect(parseQuantity("order 12 gaskets")).toBe(12);
    expect(parseQuantity("qty: 8. Thanks!")).toBe(8);
    expect(parseQuantity("buy 2 of these, 12 x 24 x 1 inch filters")).toBe(2);
  });

  test("an explicit instruction not to buy does not suggest a purchase request", () => {
    for (const phrase of ["do not buy 2 of these", "don't order these", "don’t purchase this", "never reorder this",
      "don’t get 2 of these", "do not grab two", "do not need 2 of these", "I don’t want 4 of those",
      "not 3 of these", "don’t buy this, qty 2"]) {
      expect(findPurchaseRequests(`${phrase} ${HD}`)).toEqual([]);
    }
  });
});
