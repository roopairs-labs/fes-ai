import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { SourceFormatError } from "../core/errors";
import { looseNumber, looseString, parseJsonText, parseWith } from "../core/parse";
import { clean, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "ice-o-matic";
export const ICE_O_MATIC_PAGE_URL = "https://iceomatic.com/find-a-service-technician/";
/** The Store Locator Widgets account the page embeds (`data-uid` on its widget script). Public, not a secret. */
const WIDGET_ACCOUNT = "i6LgCHJ28eygeV9GTTkxdtbvV43J8cyd";
/** The list the widget script loads. It answers as JSONP (`slw({...})`) with or without a callback. */
export const ICE_O_MATIC_DATA_URL = `https://cdn.storelocatorwidgets.com/json/${WIDGET_ACCOUNT}`;

const IceOMaticRow = z.object({
  storeid: z.union([z.string(), z.number()]),
  name: z.string(),
  country: looseString,
  data: z.object({
    address: looseString,
    phone: looseString,
    website: looseString,
    map_lat: looseNumber,
    map_lng: looseNumber,
  }),
});
export type IceOMaticRow = z.output<typeof IceOMaticRow>;

/** Unwrap `slw({...})` (or plain JSON) and read the store list. */
export function parseIceOMatic(text: string): IceOMaticRow[] {
  const trimmed = text.trim();
  const start = trimmed.indexOf("(");
  const body =
    trimmed.startsWith("{") || start < 0 ? trimmed : trimmed.slice(start + 1, trimmed.lastIndexOf(")"));
  if (!body) throw new SourceFormatError(SOURCE, "empty widget response");
  return parseWith(SOURCE, z.object({ stores: z.array(IceOMaticRow) }), parseJsonText(SOURCE, body))
    .stores;
}

export function normalizeIceOMatic(rows: IceOMaticRow[], seenAt: string): Listing[] {
  return rows.map((row) => ({
    source: SOURCE,
    sourceUrl: ICE_O_MATIC_PAGE_URL,
    seenAt,
    kind: "service_agent",
    name: clean(row.name) ?? row.name,
    address: clean(row.data.address),
    lat: toCoordinate(row.data.map_lat, 90),
    lng: toCoordinate(row.data.map_lng, 180),
    phone: toPhone(row.data.phone),
    website: toWebsite(row.data.website),
    brands: ["Ice-O-Matic"],
    evidenceLabel: "Listed by Ice-O-Matic",
  }));
}

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  return normalizeIceOMatic(parseIceOMatic(await ctx.http.text(ICE_O_MATIC_DATA_URL)), ctx.seenAt);
}

export const iceOMatic: Connector = {
  id: SOURCE,
  name: "Ice-O-Matic Find a Service Technician",
  homepage: ICE_O_MATIC_PAGE_URL,
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "iceomatic.com publishes only purchase-order terms and a privacy policy, neither with an anti-automation or reuse clause. The widget host's robots.txt answers 403 (no rules).",
  },
  brands: ["Ice-O-Matic"],
  kinds: ["service_agent"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
