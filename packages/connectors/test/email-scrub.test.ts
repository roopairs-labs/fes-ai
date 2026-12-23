import { describe, expect, test } from "bun:test";
import { normalizeAltoShaam, parseAltoShaam } from "../src/connectors/alto-shaam";
import { normalizeBullseye } from "../src/connectors/bullseye";
import { normalizeCfesa, parseCfesaPage } from "../src/connectors/cfesa";
import { normalizeIceOMatic, parseIceOMatic } from "../src/connectors/ice-o-matic";
import { normalizeJackson, parseJacksonPage } from "../src/connectors/jackson";
import { normalizeRational, parseRational } from "../src/connectors/rational";
import { normalizeTrue, parseTrueStoreSearch } from "../src/connectors/true-mfg";
import { isEmailLike, toPhone, toWebsite } from "../src/core/text";
import type { Listing } from "../src/types";
import { stripEmails, trimJacksonMarkers } from "../scripts/fixture-scrub";
import { fixture } from "./fixture-transport";

/* Review: some sources put a contact email in a phone or website field. It
   must never be republished: not in a fixture in this public repo, and not
   as a phone or link on a card. */

const SEEN_AT = "2026-12-22T00:00:00.000Z";
const EMAILS = ["dispatch@example.com", "mailto:office@example.com", "Call joe.smith@example.co"];
const json = async (name: string) => JSON.parse(await fixture(name)) as unknown;

describe("shared helpers", () => {
  test("isEmailLike spots addresses, mailto links and emails inside text", () => {
    for (const value of EMAILS) expect(isEmailLike(value)).toBe(true);
    for (const value of ["(415) 555-0100", "https://example.com/contact", "800-555-0199 ext 2"]) {
      expect(isEmailLike(value)).toBe(false);
    }
  });

  test("toPhone and toWebsite drop email-like values", () => {
    for (const value of EMAILS) {
      expect(toPhone(value)).toBeNull();
      expect(toWebsite(value)).toBeNull();
    }
    expect(toPhone(" (415) 555-0100 ")).toBe("(415) 555-0100");
    expect(toWebsite("example.com")).toBe("https://example.com/");
  });
});

/** The first row of a real fixture with its phone and website fields replaced. */
function noContact(rows: Listing[]) {
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.phone === null || !isEmailLike(row.phone)).toBe(true);
    expect(row.website === null || !isEmailLike(row.website)).toBe(true);
  }
}

describe("every connector drops emails from phone and website", () => {
  for (const email of EMAILS) {
    test(`with ${email}`, async () => {
      const alto = parseAltoShaam(await json("alto-shaam-getdata.json")).slice(0, 1);
      noContact(normalizeAltoShaam(alto.map((r) => ({ ...r, phone: email, phone2: email, website: email })), SEEN_AT));

      const cfesa = parseCfesaPage(await json("cfesa-listings-page1.json")).slice(0, 1);
      noContact(normalizeCfesa(cfesa.map((r) => ({ ...r, phone: email, phone_2: email, website: email })), SEEN_AT));

      const ice = parseIceOMatic(await fixture("ice-o-matic-stores.js")).slice(0, 1);
      noContact(normalizeIceOMatic(ice.map((r) => ({ ...r, data: { ...r.data, phone: email, website: email } })), SEEN_AT));

      const jackson = parseJacksonPage(await fixture("jackson-find-an-agent.html"))
        .filter((r) => r.contact_category === "Service Agent" && r.contact_company_name)
        .slice(0, 1);
      noContact(
        normalizeJackson(
          jackson.map((r) => ({
            ...r,
            contact_company_phone: email,
            company_toll_free_phone: email,
            contact_company_website_url: email,
          })),
          SEEN_AT,
        ),
      );

      const trueRows = parseTrueStoreSearch(await json("true-store-search.json")).slice(0, 1);
      noContact(normalizeTrue(trueRows.map((r) => ({ ...r, phone: email, url: email })), SEEN_AT, "https://example.test"));

      noContact(
        normalizeRational(
          parseRational({ partner: [{ name: "Mixed", location: { lat: "37.7", lng: "-122.4" }, phone: [email], servicePhone: email, url: email }] }),
          SEEN_AT,
        ),
      );

      noContact(
        normalizeBullseye(
          {
            id: "pitco",
            name: "x",
            brand: "Pitco",
            subdomain: "x",
            interfaceName: "x",
            pagePath: "pages",
            kind: "service_agent",
            terms: { status: "allowed", checkedOn: "2026-12-23", note: "test" },
          },
          [{ Id: 1, Name: "Mixed", PhoneNumber: email, URL: email }],
          SEEN_AT,
        ),
      );
    });
  }
});

describe("fixture capture", () => {
  const html = `<script>
    markers[0] = {
      title: "Acme Service",
      lat: 37.7,
      contact_category: "Service Agent",
      contact_company_phone: "joe@acme.example",
      contact_company_website_url: "mailto:info@acme.example",
      contact_company_street_address: "1 Main St (email sam@acme.example)",
      contact_email: "sam@acme.example",
      contact_name: "Sam Smith",
    };
  </script>`;

  test("Jackson trimming keeps parser fields only and scrubs email-like values from them", () => {
    const out = trimJacksonMarkers(html, "https://example.test/agents");
    expect(out).not.toMatch(/@/);
    expect(out).not.toContain("Sam Smith");
    expect(out).toContain('title: "Acme Service"');
    expect(out).toContain("contact_company_phone");
    const [row] = parseJacksonPage(out);
    expect(row?.contact_company_phone ?? "").toBe("");
    expect(row?.contact_company_website_url ?? "").toBe("");
  });

  test("stripEmails blanks email values in any field and email-named fields", () => {
    expect(stripEmails({ phone: "a@b.co", Email: "x", list: ["c@d.io", "ok"], n: 1 })).toEqual({
      phone: "",
      Email: "",
      list: ["", "ok"],
      n: 1,
    });
  });
});
