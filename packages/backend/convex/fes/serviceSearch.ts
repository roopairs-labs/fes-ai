import { BRAND_RESOURCES } from "../builtinSkills/brandResources";
import { hasEmergencySearchTerms } from "../inference/searchSafety";
import type { FesInput } from "./input";

const SERVICE_ASK = /^\s*who\s+(?:(?:can|could|will|would)\s+(?:install|repair|fix|service)|installs|repairs|fixes|services)\b/i;
const PART_REFERENCE = /^\s*(?:it|this|that|the (?:part|gasket|seal|unit))\s*(?:[?.!]|$|\b(?:near|around|in|zip)\s)/i;
const ZIP = /\b(?:near|around|in|zip(?: code)?)\s+(\d{5})(?:-\d{4})?[?.!]?\s*$/i;
const BRAND_NAMES = BRAND_RESOURCES.map(({ brand }) => ({
  brand,
  word: new RegExp(`\\b${brand}\\b`, "i"),
}));
const TRADES = [
  [/\b(?:refrigerat\w*|fridges?|freezers?|coolers?|chillers?)\b/i, "refrigeration"],
  [/\b(?:dishwashers?|dishmachines?)\b/i, "dishwasher"],
  [/\bice machines?\b/i, "ice machine"],
  [/\bfryers?\b/i, "fryer"],
  [/\bovens?\b/i, "oven"],
] as const;

export type LocalBrandService = { brand: string; zip: string; trade: string };

export function localServiceRoute(said: readonly string[]): LocalBrandService | "safety-first" | null {
  const latest = said.at(-1) ?? "";
  const verb = SERVICE_ASK.exec(latest);
  const location = ZIP.exec(latest);
  if (!verb || !location || /[.?!;]|\b(?:authorized|certified|warranty|only|not|or)\b/i.test(latest.slice(0, location.index))) return null;
  const [, zip] = location;
  if (Number(zip) < 501) return null;
  const referent = PART_REFERENCE.test(latest.slice(verb[0].length));
  const equipment = referent ? (said.at(-2) ?? "") : latest;
  const brands = BRAND_NAMES.filter(({ word }) => word.test(equipment));
  const trades = TRADES.filter(([words]) => words.test(equipment));
  if (brands.length !== 1 || trades.length !== 1) return null;
  if (hasEmergencySearchTerms(latest) || (referent && hasEmergencySearchTerms(equipment))) return "safety-first";
  return { brand: brands[0].brand, zip, trade: trades[0][1] };
}

export function serviceFallbackInput(input: FesInput, service: LocalBrandService): FesInput {
  const { place, equipment, limit } = input;
  return {
    zip: service.zip,
    ...(place ? { place } : {}),
    type: "service-companies",
    query: service.trade,
    equipment: equipment ?? service.trade,
    ...(limit ? { limit } : {}),
  };
}
