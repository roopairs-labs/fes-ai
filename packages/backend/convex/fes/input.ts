import { abbreviation, placeState, tidyPlace } from "./placeCheck";

/* The JSON schemas in tools.ts are a hint to the model, not a check: the AI SDK
   hands `execute` whatever JSON came back. This reads it once, into the one
   spelling the duplicate check, the directory request and the nearest-first
   sort all share. A field that can't be read stops the lookup, because
   searching without it would answer a different question. */

/** Every argument a FES Directory tool takes, once read. */
export type FesInput = {
  query?: string;
  brand?: string;
  type?: string;
  relation?: string;
  state?: string;
  zip?: string;
  place?: string;
  radiusMiles?: number;
  openNow?: boolean;
  limit?: number;
  slug?: string;
  slugs?: string[];
  equipment?: string;
  equipmentBrand?: string;
};

/** One advertised argument: the JSON Schema the model sees, which also sets
 *  the bounds its value is read with. */
export type FieldRule = {
  type: "string" | "integer" | "boolean" | "array";
  description?: string;
  pattern?: string;
  enum?: string[];
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: FieldRule;
  minItems?: number;
  maxItems?: number;
};

export type InputRules = {
  type: "object";
  properties: { [field in keyof FesInput]?: FieldRule };
  required?: (keyof FesInput)[];
  additionalProperties: false;
};

type Fields = Record<string, unknown>;
type Reader = (value: unknown, field: string, rule: FieldRule) => FesInput[keyof FesInput];

/** The message says what the field must be, for the model to fix or ask about. */
class UnreadableInput extends Error {}

export function readInput(
  rules: InputRules,
  raw: unknown,
): { ok: true; input: FesInput } | { ok: false; problem: string } {
  try {
    const given = "zip" in rules.properties ? flatLocation(givenFields(raw)) : givenFields(raw);
    const input: Fields = {};
    for (const [field, rule] of Object.entries(rules.properties)) {
      if (isBlank(given[field])) continue;
      const value = READERS[field as keyof FesInput](given[field], field, rule);
      if (value !== undefined) input[field] = value;
    }
    const stray = strayDetail(rules, given, input);
    if (stray) {
      throw new UnreadableInput(`${stray} is not a field here. The fields are ${Object.keys(rules.properties).join(", ")}.`);
    }
    const missing = rules.required?.find((field) => input[field] === undefined);
    if (missing === "zip") {
      throw new UnreadableInput("zip is missing. With only a city, use search_companies with place.");
    }
    if (missing) throw new UnreadableInput(`${missing} is missing.`);
    /* The brand lookup can't search a city, and cuts a long list before we see
       it, so ask for the city's state. */
    if (rules.properties.state && typeof input.place === "string" && !input.zip) {
      input.state ??= placeState(input.place);
      if (!input.state) {
        throw new UnreadableInput('place must be a city and its state, e.g. "Houston, TX". For a whole state, use state.');
      }
    }
    return { ok: true, input };
  } catch (error) {
    if (error instanceof UnreadableInput) return { ok: false, problem: error.message };
    throw error;
  }
}

/** Models fill a field they don't need with "", null, false or []. */
const isBlank = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === false ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0);

function givenFields(raw: unknown): Fields {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => !isBlank(value)));
}

/** A detail only another tool has a field for. A company search that dropped it
 *  would answer a wider question. Beside a ZIP, a state adds nothing. */
function strayDetail({ properties }: InputRules, given: Fields, { zip }: Fields): string | undefined {
  if (!properties.zip || !properties.limit) return undefined;
  return Object.keys(given).find(
    (field) =>
      field in READERS &&
      !(field in properties) &&
      READERS[field as keyof FesInput] !== readFormContext &&
      !(field === "state" && zip),
  );
}

/** Moves a ZIP or city out of `near`, the directory's own shape, and a ZIP out
 *  of the end of a place ("Fremont, CA 94538"). The ZIP is what gets searched,
 *  so beside it a place that isn't text can go, and so can the rest of an
 *  address that isn't "City, ST": the city check would have to guess. */
function flatLocation({ near, ...given }: Fields): Fields {
  const nested: Fields =
    typeof near === "object" ? givenFields(near) : near === undefined ? {} : { place: String(near) };
  const flat: Fields = { zip: nested.zip, place: nested.place, ...given };
  if (Object.keys(nested).length > 0 && flat.zip === undefined && flat.place === undefined) {
    throw new UnreadableInput("near is not a field here: use zip, or place as City, ST.");
  }
  if (typeof flat.place !== "string") return flat.zip === undefined ? flat : { ...flat, place: undefined };
  if (flat.zip !== undefined) return flat;
  const place = flat.place.trim();
  const zip = /(?:^|[\s,])(\d{5})(?:-\d{4})?$/.exec(place);
  if (!zip) return flat;
  const city = place.slice(0, zip.index).replace(/,$/, "");
  return { ...flat, zip: zip[1], place: placeState(city) ? city : undefined };
}

const tidy = (text: string) => text.trim().replace(/\s+/g, " ");

/** A list or object reads as no text, so the reader refuses it. */
const asText = (value: unknown) => (typeof value === "object" ? "" : String(value).trim());

const readText = (value: unknown, field: string) => {
  if (typeof value !== "string") throw new UnreadableInput(`${field} must be text.`);
  return tidy(value);
};

const readPlace: Reader = (value, field) => tidyPlace(readText(value, field));

/** Only the Request service form reads these, so an odd one is dropped. */
const readFormContext: Reader = (value) => (typeof value === "string" ? tidy(value) : undefined);

/** Sent as a number, 02134 arrives without its zero. The lowest US ZIP is 00501,
 *  so anything under it (models write 0) stands for none. */
const readZip: Reader = (value) => {
  const text = typeof value === "number" ? String(value).padStart(5, "0") : asText(value);
  const zip = /^(\d{5})(?:-?\d{4})?$/.exec(text)?.[1];
  if (!zip) throw new UnreadableInput("zip must be a 5-digit US ZIP.");
  return Number(zip) < 501 ? undefined : zip;
};

const readState: Reader = (value) => {
  const text = asText(value);
  const state = /^[a-z]{2}$/i.test(text) ? text.toUpperCase() : abbreviation(text);
  if (!state) throw new UnreadableInput("state must be a US state, e.g. CA.");
  return state;
};

/** "Dealers & Distributors" and "dealers-distributors" are dealers-and-distributors. */
const readChoice: Reader = (value, field, { enum: choices = [] }) => {
  const words = (text: string) =>
    (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => word !== "and").join(" ");
  const choice = choices.find((name) => words(name) === words(asText(value)));
  if (!choice) throw new UnreadableInput(`${field} must be one of: ${choices.join(", ")}.`);
  return choice;
};

const wholeNumber = (value: unknown) => Math.round(Number.parseFloat(asText(value)));

/** Bounds what is searched, so an impossible radius is a question, not a guess. */
const readMiles: Reader = (value, field, { minimum = 5, maximum = 250 }) => {
  const miles = wholeNumber(value);
  if (miles >= minimum && miles <= maximum) return miles;
  throw new UnreadableInput(`${field} must be a number from ${minimum} to ${maximum}.`);
};

/** Only cuts the list, so it bends into range, and "all" or zero asks for no cut. */
const readLimit: Reader = (value, _field, { maximum = 25 }) => {
  const limit = wholeNumber(value);
  return limit >= 1 ? Math.min(limit, maximum) : undefined;
};

/** False is the same as leaving it out. */
const readSwitch: Reader = (value, field) => {
  if (value === true || value === "true") return true;
  if (value === "false") return undefined;
  throw new UnreadableInput(`${field} must be true or false.`);
};

const readSlugs: Reader = (value, field, { minItems = 2, maxItems = 4 }) => {
  const slugs = (Array.isArray(value) ? value : [])
    .filter((slug) => !isBlank(slug))
    .map((slug) => readText(slug, field));
  if (slugs.length < minItems || slugs.length > maxItems) {
    throw new UnreadableInput(`${field} must be ${minItems} to ${maxItems} company slugs.`);
  }
  return slugs;
};

const READERS: Record<keyof FesInput, Reader> = {
  query: readText,
  brand: readText,
  type: readChoice,
  relation: readChoice,
  state: readState,
  zip: readZip,
  place: readPlace,
  radiusMiles: readMiles,
  openNow: readSwitch,
  limit: readLimit,
  slug: readText,
  slugs: readSlugs,
  equipment: readFormContext,
  equipmentBrand: readFormContext,
};
