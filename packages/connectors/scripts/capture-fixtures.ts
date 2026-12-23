/**
 * Capture each fixture with one polite request, strip contact emails and anything key-like,
 * and write it under fixtures/. Run by hand only, never from tests:
 *
 *   bun run capture-fixtures            # live, one request per fixture (plus robots.txt)
 *   RAW_DIR=/path bun run capture-fixtures   # re-sanitize earlier raw captures, no network
 *   ONLY=rational,jackson bun run capture-fixtures   # just these steps
 *
 * The Bullseye search needs the runtime key from the config response; it is used for the one
 * call and replaced with a placeholder before anything is written.
 */
import { ALTO_SHAAM_DATA_URL, ALTO_SHAAM_REQUEST } from "../src/connectors/alto-shaam";
import {
  bullseyeConfigUrl,
  bullseyeSearchUrl,
  parseBullseyeConfig,
} from "../src/connectors/bullseye";
import { cfesaListingsUrl } from "../src/connectors/cfesa";
import { ICE_O_MATIC_DATA_URL } from "../src/connectors/ice-o-matic";
import { JACKSON_AGENTS_URL } from "../src/connectors/jackson";
import { RATIONAL_DATA_URL } from "../src/connectors/rational";
import { trueStoreSearchUrl } from "../src/connectors/true-mfg";
import { zippopotamUrl } from "../src/core/geocode";
import { PoliteHttp, type PoliteRequest } from "../src/core/http";
import {
  FIXTURE_POINT,
  FIXTURE_RADIUS_MILES,
  FIXTURE_ZIP,
  REDACTED_KEY,
} from "../test/fixture-constants";

const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;
const RAW_DIR = process.env.RAW_DIR;
const http = new PoliteHttp({ timeoutMs: 30_000 });

async function raw(name: string, url: string, request: PoliteRequest = {}): Promise<string> {
  if (RAW_DIR) return Bun.file(`${RAW_DIR}/${name}`).text();
  const text = await http.text(url, request);
  return text;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

/** Contact emails are not needed by any parser and should not be republished in a public repo.
 *  Some sources put an email in a phone or website field, so any email-like value is blanked. */
function stripEmails(value: unknown): unknown {
  if (typeof value === "string") return EMAIL.test(value) ? "" : value;
  if (Array.isArray(value)) return value.map(stripEmails);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /e-?mail/i.test(k) && typeof v === "string" ? "" : stripEmails(v),
      ]),
    );
  }
  return value;
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const write = (name: string, body: string) => Bun.write(`${FIXTURES}${name}`, body);

async function cfesa() {
  const rows = JSON.parse(await raw("cfesa.json", cfesaListingsUrl(1))) as Array<
    Record<string, unknown>
  >;
  const slim = rows.map(({ _links, images, ...rest }) => rest);
  await write("cfesa-listings-page1.json", json(stripEmails(slim)));
}

async function altoShaam() {
  const rows = JSON.parse(await raw("alto.json", ALTO_SHAAM_DATA_URL, ALTO_SHAAM_REQUEST));
  await write("alto-shaam-getdata.json", json(stripEmails(rows)));
}

async function trueMfg() {
  const url = trueStoreSearchUrl({ point: FIXTURE_POINT, radiusMiles: FIXTURE_RADIUS_MILES });
  await write("true-store-search.json", json(stripEmails(JSON.parse(await raw("true.json", url)))));
}

async function bullseye(id: string, interfaceName: string) {
  const configText = await raw(`${id}-config.json`, bullseyeConfigUrl(interfaceName));
  const config = parseBullseyeConfig(id, JSON.parse(configText));
  const where = { point: FIXTURE_POINT, zip: FIXTURE_ZIP, radiusMiles: FIXTURE_RADIUS_MILES };
  const search = JSON.parse(await raw(`${id}-search.json`, bullseyeSearchUrl(config, where)));
  const { clientId, currentInterfaceConfigurationID, interfaceConfigCategories } = config;
  await write(
    `bullseye-${id}-config.json`,
    json({
      clientId,
      apiKey: REDACTED_KEY,
      currentInterfaceConfigurationID,
      interfaceConfigCategories: (interfaceConfigCategories ?? []).map(({ categoryId }) => ({
        categoryId,
      })),
    }),
  );
  const slim = (search.ResultList as Array<Record<string, unknown>>).map(
    ({ BusinessHours, DailyHoursList, CategoryTree, Attributes, ComplexAttributes, ...rest }) =>
      rest,
  );
  await write(`bullseye-${id}-search.json`, json(stripEmails({ ...search, ResultList: slim })));
}

const pitco = () => bullseye("pitco", "PitcoServiceLocator");
const southbend = () => bullseye("southbend", "SouthbendCrownServiceAgents");

/** Rational's file lists every partner worldwide; the fixture keeps the US rows only. */
async function rational() {
  const data = JSON.parse(await raw("rational.json", RATIONAL_DATA_URL)) as {
    partner: Array<Record<string, unknown>>;
  };
  const us = data.partner.filter((p) => p.country === "US");
  await write("rational-servicepartners-us.json", json(stripEmails({ partner: us })));
}

/** Keep only the store list: the widget response also carries the account's map API keys. */
async function iceOMatic() {
  const text = await raw("ice-o-matic.js", ICE_O_MATIC_DATA_URL);
  const body = JSON.parse(text.slice(text.indexOf("(") + 1, text.lastIndexOf(")"))) as {
    stores: Array<Record<string, unknown>>;
  };
  const stores = body.stores.map(({ storeid, name, country, data }) => ({ storeid, name, country, data }));
  await write("ice-o-matic-stores.js", `slw(${JSON.stringify(stripEmails({ stores }), null, 2)})\n`);
}

/** Keep only the markers[] entries and the fields the parser reads (no contact names or emails). */
async function jackson() {
  const html = await raw("jackson.html", JACKSON_AGENTS_URL);
  const keep = [
    "title",
    "lat",
    "lng",
    "contact_category",
    "contact_company_name",
    "contact_company_street_address",
    "contact_company_city_state_zip",
    "contact_company_phone",
    "company_toll_free_phone",
    "contact_company_website_url",
  ];
  const blocks = [...html.matchAll(/markers\[(\d+)\]\s*=\s*\{([\s\S]*?)\};/g)].map(([, i, body]) => {
    const lines = (body ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => keep.some((k) => l.startsWith(`${k}:`)));
    return `\t\t\tmarkers[${i}] = {\n\t\t\t\t${lines.join("\n\t\t\t\t")}\n\t\t\t};`;
  });
  if (blocks.length === 0) throw new Error("jackson: markers not found");
  await write(
    "jackson-find-an-agent.html",
    `<!doctype html>\n<!-- Trimmed capture of ${JACKSON_AGENTS_URL}: only the markers[] script, parser fields only. -->\n<html><body>\n<script>\n\t\tvar markers = [];\n${blocks.join("\n")}\n</script>\n</body></html>\n`,
  );
}

async function zip() {
  await write(
    "zippopotam-94122.json",
    json(JSON.parse(await raw("zip.json", zippopotamUrl(FIXTURE_ZIP)))),
  );
}

const STEPS = { cfesa, altoShaam, trueMfg, pitco, southbend, rational, iceOMatic, jackson, zip };
const only = process.env.ONLY?.split(",").map((s) => s.trim());
for (const [name, step] of Object.entries(STEPS)) {
  if (only && !only.includes(name)) continue;
  await step();
  console.log(`captured ${name}`);
}
