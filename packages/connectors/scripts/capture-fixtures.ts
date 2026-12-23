/**
 * Capture each fixture with one polite request, strip contact emails and anything key-like,
 * and write it under fixtures/. Run by hand only, never from tests:
 *
 *   bun run capture-fixtures            # live, one request per fixture (plus robots.txt)
 *   RAW_DIR=/path bun run capture-fixtures   # re-sanitize earlier raw captures, no network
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
import { HOBART_LOCATIONS_URL, hobartZipSearchUrl } from "../src/connectors/hobart";
import { HOSHIZAKI_LOCATOR_URL } from "../src/connectors/hoshizaki";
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

/** Contact emails are not needed by any parser and should not be republished in a public repo. */
function stripEmails(value: unknown): unknown {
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

async function hobart() {
  const html = await raw("hobart.html", HOBART_LOCATIONS_URL);
  const settings = /data-drupal-selector="drupal-settings-json"[^>]*>([\s\S]*?)<\/script>/.exec(
    html,
  )?.[1];
  if (!settings) throw new Error("hobart: settings script not found");
  const { hobart_contact_us } = JSON.parse(settings) as { hobart_contact_us: unknown };
  const blob = JSON.stringify(stripEmails({ hobart_contact_us })).replaceAll("</", "<\\/");
  await write(
    "hobart-locations.html",
    `<!doctype html>\n<!-- Trimmed capture of ${HOBART_LOCATIONS_URL}: only the hobart_contact_us settings are kept. -->\n<html><body>\n<script type="application/json" data-drupal-selector="drupal-settings-json">${blob}</script>\n</body></html>\n`,
  );
  await write(
    "hobart-zipsearch.json",
    json(JSON.parse(await raw("hobart-zip.json", hobartZipSearchUrl(FIXTURE_ZIP)))),
  );
}

async function altoShaam() {
  const rows = JSON.parse(await raw("alto.json", ALTO_SHAAM_DATA_URL, ALTO_SHAAM_REQUEST));
  await write("alto-shaam-getdata.json", json(stripEmails(rows)));
}

async function hoshizaki() {
  const html = await raw("hoshizaki.html", HOSHIZAKI_LOCATOR_URL);
  const array = /const\s+accountData\s*=\s*(\[[\s\S]*?\])\s*;/.exec(html)?.[1];
  if (!array) throw new Error("hoshizaki: accountData not found");
  const rows = stripEmails(JSON.parse(array));
  await write(
    "hoshizaki-locator.html",
    `<!doctype html>\n<!-- Trimmed capture of ${HOSHIZAKI_LOCATOR_URL}: only the accountData script is kept. -->\n<html><body>\n<script>\n    const accountData = ${JSON.stringify(rows, null, 4)};\n</script>\n</body></html>\n`,
  );
}

async function trueMfg() {
  const url = trueStoreSearchUrl({ point: FIXTURE_POINT, radiusMiles: FIXTURE_RADIUS_MILES });
  await write("true-store-search.json", json(stripEmails(JSON.parse(await raw("true.json", url)))));
}

async function pitco() {
  const configText = await raw("bullseye-config.json", bullseyeConfigUrl("PitcoServiceLocator"));
  const config = parseBullseyeConfig("pitco", JSON.parse(configText));
  const where = { point: FIXTURE_POINT, zip: FIXTURE_ZIP, radiusMiles: FIXTURE_RADIUS_MILES };
  const search = JSON.parse(await raw("bullseye-search.json", bullseyeSearchUrl(config, where)));
  await write("bullseye-pitco-config.json", json({ ...config, apiKey: REDACTED_KEY }));
  const slim = (search.ResultList as Array<Record<string, unknown>>).map(
    ({ BusinessHours, DailyHoursList, CategoryTree, Attributes, ComplexAttributes, ...rest }) =>
      rest,
  );
  await write("bullseye-pitco-search.json", json(stripEmails({ ...search, ResultList: slim })));
}

async function zip() {
  await write(
    "zippopotam-94122.json",
    json(JSON.parse(await raw("zip.json", zippopotamUrl(FIXTURE_ZIP)))),
  );
}

for (const step of [cfesa, hobart, altoShaam, hoshizaki, trueMfg, pitco, zip]) {
  await step();
  console.log(`captured ${step.name}`);
}
