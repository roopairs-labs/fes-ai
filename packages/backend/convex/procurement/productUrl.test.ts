import { describe, expect, test } from "vitest";

import { parseProductUrl, productVendor } from "./productUrl";

/* The rulebook both the chat link and the Orders backend trust: what goes
   in must come out canonical, and everything off the four product-page
   shapes must come out null. */

describe("accepted product pages", () => {
  const cases: [string, string, string | undefined][] = [
    [
      "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212",
      "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212",
      "Milwaukee M18 FUEL Hammer Drill 2904 22",
    ],
    [
      "http://homedepot.com/p/317191212/",
      "https://www.homedepot.com/p/317191212",
      undefined,
    ],
    [
      "www.homedepot.com/p/Ridgid-Shop-Vac/202018536?MERCH=REC-_-x&cm_mmc=abc#reviews",
      "https://www.homedepot.com/p/Ridgid-Shop-Vac/202018536",
      "Ridgid Shop Vac",
    ],
    [
      "https://www.lowes.com/pd/DEWALT-20V-MAX-Drill/1000580213?idProductFound=true",
      "https://www.lowes.com/pd/DEWALT-20V-MAX-Drill/1000580213",
      "DEWALT 20V MAX Drill",
    ],
    [
      "https://WWW.LOWES.COM/pd/5001234",
      "https://www.lowes.com/pd/5001234",
      undefined,
    ],
    [
      "https://www.amazon.com/dp/B07ZPKBL9V",
      "https://www.amazon.com/dp/B07ZPKBL9V",
      undefined,
    ],
    [
      "https://amazon.com/Honeywell-Filter-FPR-7/dp/b07zpkbl9v/ref=sr_1_3?keywords=filter&tag=aff-20",
      "https://www.amazon.com/dp/B07ZPKBL9V",
      "Honeywell Filter FPR 7",
    ],
    [
      "https://www.amazon.com/gp/product/B07ZPKBL9V",
      "https://www.amazon.com/dp/B07ZPKBL9V",
      undefined,
    ],
    [
      "https://www.grainger.com/product/DAYTON-Condenser-Fan-Motor-1-3-HP-4M206",
      "https://www.grainger.com/product/DAYTON-Condenser-Fan-Motor-1-3-HP-4M206",
      "DAYTON Condenser Fan Motor 1 3 HP",
    ],
    [
      "https://grainger.com/product/48XW37?searchQuery=drill",
      "https://www.grainger.com/product/48XW37",
      undefined,
    ],
  ];

  for (const [raw, url, title] of cases) {
    test(raw, () => {
      const parsed = parseProductUrl(raw);
      expect(parsed).toEqual(title === undefined ? { url } : { url, title });
      /* Canonical output is a fixed point. */
      expect(parseProductUrl(parsed!.url)?.url).toBe(url);
    });
  }

  test("vendor detection", () => {
    expect(productVendor("https://www.homedepot.com/p/317191212")).toBe("homedepot");
    expect(productVendor("https://www.lowes.com/pd/5001234")).toBe("lowes");
    expect(productVendor("https://www.amazon.com/dp/B07ZPKBL9V")).toBe("amazon");
    expect(productVendor("https://www.grainger.com/product/48XW37")).toBe("grainger");
    expect(productVendor("https://www.partstown.com/x/p/123456")).toBeNull();
  });
});

describe("refused links", () => {
  const refused: [string, string][] = [
    ["Parts Town", "https://www.partstown.com/carrier/car-hc41ae234/p/HC41AE234"],
    ["Canadian Home Depot", "https://www.homedepot.ca/product/drill/1000123456"],
    ["UK Amazon", "https://www.amazon.co.uk/dp/B07ZPKBL9V"],
    ["Amazon short link", "https://amzn.to/3xYzAbC"],
    ["a.co short link", "https://a.co/d/abc1234"],
    ["lookalike host", "https://www.homedepot.com.evil.io/p/x/317191212"],
    ["lookalike prefix", "https://evilhomedepot.com/p/x/317191212"],
    ["other subdomain", "https://secure2.homedepot.com/p/x/317191212"],
    ["credentials", "https://user:pass@www.homedepot.com/p/x/317191212"],
    ["username only", "https://token@www.amazon.com/dp/B07ZPKBL9V"],
    ["port", "https://www.homedepot.com:8443/p/x/317191212"],
    ["javascript scheme", "javascript:alert(1)//www.homedepot.com/p/317191212"],
    ["ftp scheme", "ftp://www.homedepot.com/p/317191212"],
    ["no scheme, no www", "homedepot.com/p/317191212"],
    ["protocol-relative", "//www.homedepot.com/p/317191212"],
    ["search page", "https://www.homedepot.com/s/drill?NCNI-5"],
    ["category page", "https://www.homedepot.com/b/Tools/N-5yc1vZc1xy"],
    ["HD id too short", "https://www.homedepot.com/p/x/12345"],
    ["HD extra segment", "https://www.homedepot.com/p/a/b/317191212"],
    ["percent-escaped slash", "https://www.homedepot.com/p/a%2F..%2Fb/317191212"],
    ["percent-escaped slug", "https://www.lowes.com/pd/Drill%20Kit/1000580213"],
    ["dot segment escape", "https://www.homedepot.com/p/../../account/317191212"],
    ["non-ASCII slug", "https://www.homedepot.com/p/Taladro-ñ/317191212"],
    ["Lowe's wrong prefix", "https://www.lowes.com/p/Drill/1000580213"],
    ["Amazon bad ASIN", "https://www.amazon.com/dp/B07ZPK"],
    ["Amazon cart", "https://www.amazon.com/gp/cart/view.html"],
    ["Amazon signin", "https://www.amazon.com/ap/signin?openid.return_to=x"],
    ["Grainger no item digit", "https://www.grainger.com/product/DAYTON-Motor"],
    ["Grainger category", "https://www.grainger.com/category/tools"],
    ["Grainger nested", "https://www.grainger.com/product/info/48XW37"],
    ["whitespace", "https://www.homedepot.com/p/x/317191212 extra"],
    ["backslash", "https://www.homedepot.com\\@evil.io/p/x/317191212"],
    ["empty", ""],
    ["too long", `https://www.homedepot.com/p/${"a".repeat(2100)}/317191212`],
  ];

  for (const [label, raw] of refused) {
    test(label, () => {
      expect(parseProductUrl(raw)).toBeNull();
    });
  }
});
