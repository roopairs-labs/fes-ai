import { describe, expect, test } from "bun:test";

import { assertSafeFetchUrl, isBlockedHost } from "../convex/inference/urlSafety";

/* The SSRF guard reads the URL's own normalised hostname. Every literal here
   was either seen getting through the old check or is a special-purpose
   range it missed. Nothing is fetched. */

const allowed = (url: string) => {
  try {
    assertSafeFetchUrl(url);
    return true;
  } catch {
    return false;
  }
};

describe("blocked literals", () => {
  const blocked: [string, string][] = [
    // Seen passing the old check.
    ["https://[::ffff:127.0.0.1]/", "IPv4-mapped loopback (parser makes it ::ffff:7f00:1)"],
    ["https://[::ffff:7f00:1]/", "IPv4-mapped loopback in hex"],
    ["https://[::ffff:169.254.169.254]/", "IPv4-mapped cloud metadata"],
    ["https://[::ffff:a9fe:a9fe]/", "IPv4-mapped metadata in hex"],
    ["https://[64:ff9b::a9fe:a9fe]/", "NAT64 metadata"],
    ["https://[64:ff9b::10.0.0.1]/", "NAT64 private"],
    ["https://localhost./", "trailing-dot localhost"],
    ["https://metadata.google.internal./", "trailing-dot .internal"],
    ["https://printer.local./", "trailing-dot .local"],
    ["https://198.18.0.1/", "benchmarking 198.18.0.0/15"],
    ["https://198.19.255.255/", "benchmarking upper half"],
    // Other special ranges and IPv6 forms.
    ["https://[::127.0.0.1]/", "IPv4-compatible"],
    ["https://[::ffff:0:a00:1]/", "IPv4-translated private"],
    ["https://[64:ff9b:1::1]/", "local-use NAT64"],
    ["https://[2002:a9fe:a9fe::1]/", "6to4 wrapping metadata"],
    ["https://[2002:7f00:1::]/", "6to4 wrapping loopback"],
    ["https://[2001:0:4136:e378:8000:63bf:80ff:fffe]/", "Teredo wrapping 127.0.0.1"],
    ["https://[fd00::1]/", "unique local"],
    ["https://[fe80::1]/", "link-local"],
    ["https://[fec0::1]/", "site-local"],
    ["https://[ff02::1]/", "multicast"],
    ["https://[100::1]/", "discard prefix"],
    ["https://[2001:db8::1]/", "documentation"],
    ["https://[::]/", "unspecified"],
    ["https://[::1]/", "loopback"],
    ["https://0.0.0.0/", "this network"],
    ["https://0.1.2.3/", "this network /8"],
    ["https://100.64.0.1/", "CGNAT"],
    ["https://100.127.255.255/", "CGNAT upper"],
    ["https://192.0.0.8/", "IETF protocol assignments"],
    ["https://192.0.2.1/", "TEST-NET-1"],
    ["https://192.88.99.1/", "6to4 relay"],
    ["https://198.51.100.1/", "TEST-NET-2"],
    ["https://203.0.113.1/", "TEST-NET-3"],
    ["https://224.0.0.1/", "multicast"],
    ["https://240.0.0.1/", "reserved"],
    ["https://255.255.255.255/", "broadcast"],
    ["https://2130706433/", "decimal loopback"],
    ["https://0x7f.1/", "hex loopback"],
    ["https://0177.0.0.1/", "octal loopback"],
    ["https://169.254.169.254/", "metadata"],
    ["https://10.0.0.1/", "private"],
    ["https://172.16.0.1/", "private"],
    ["https://192.168.1.1/", "private"],
    ["https://127.0.0.1./", "trailing-dot IPv4"],
    ["https://LOCALHOST/", "case"],
    ["https://router.home.arpa/", "home.arpa"],
    ["https://box.localdomain/", "localdomain"],
    ["https://app.localhost/", "subdomain of localhost"],
  ];
  for (const [url, why] of blocked) {
    test(`${why}: ${url}`, () => {
      expect(allowed(url)).toBe(false);
    });
  }
});

describe("public hosts still pass", () => {
  for (const url of [
    "https://mcp.example.com/mcp",
    "https://backend.composio.dev/tool_router/trs_1/mcp",
    "https://8.8.8.8/",
    "https://100.63.255.255/",
    "https://100.128.0.1/",
    "https://172.32.0.1/",
    "https://198.17.255.255/",
    "https://198.20.0.1/",
    "https://[2606:4700::1111]/",
    "https://[2001:4860:4860::8888]/",
    "https://[::ffff:8.8.8.8]/",
    "https://[64:ff9b::808:808]/",
    "https://[2002:808:808::1]/",
    "https://example.com./",
    "https://internal.example.com/",
  ]) {
    test(url, () => {
      expect(allowed(url)).toBe(true);
    });
  }
});

describe("shape checks", () => {
  test("http and junk are refused with their own message", () => {
    expect(() => assertSafeFetchUrl("http://example.com")).toThrow(/https/);
    expect(() => assertSafeFetchUrl("not a url")).toThrow(/valid URL/);
  });
  test("an IPv6-looking host that doesn't parse is refused", () => {
    expect(isBlockedHost("[1:2:3]")).toBe(true);
    expect(isBlockedHost(".")).toBe(true);
  });
});
