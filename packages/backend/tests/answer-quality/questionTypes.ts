/* What a question asks for, and whether FES AI's data can answer it today.
   Counts are from docs/fes/research/fes-data-tools.md (22 December 2026). */

/** Facts FES AI does not hold yet. */
export const GAPS = {
  service_areas: "Confirmed service areas. None is published, so every coverage answer is unknown.",
  hours: "Opening hours. On file for 28 of 214 locations, all from Jackson's own list.",
  owner: "Who owns a brand. The directory names an owner for 67 of 290 brands, and gives Hobart as its own owner.",
  equipment: "What equipment each company works on. The directory has brands, not equipment types.",
  parts: "A parts catalog: part numbers by model, prices and stock.",
  manuals: "A manuals library: error codes, specifications and procedures by model.",
  playbook: "A built-in playbook for this equipment.",
  warranty_terms: "Warranty terms by brand and model.",
  prices: "Labor rates, trip fees and repair prices.",
  reviews: "Ratings and reviews.",
  credentials: "Licenses and certifications, apart from CFESA membership.",
  outside_us: "Companies outside the United States.",
  locator: "The manufacturer's own service list, where its terms don't allow reading it or no connector exists yet.",
} as const;

export type Gap = keyof typeof GAPS;

/** Whether the data behind FES AI holds the answer. */
export type DataState = "yes" | "partly" | "not_yet" | "none_needed";

type QuestionType = {
  label: string;
  data: DataState;
  gap?: Gap;
  /** The line the model's instructions need, when nothing in the data can stop a guess. */
  rule?: RegExp;
};

const NEVER = "\\b(?:never|don't|do not)\\b[^.]*";

export const QUESTION_TYPES = {
  service_by_brand: { label: "Who services a brand near a place", data: "yes" },
  service_by_equipment: { label: "Who repairs a kind of equipment near a place", data: "partly", gap: "equipment" },
  service_nearby: { label: "Which Service Companies are close", data: "yes" },
  manufacturer_list: { label: "A manufacturer's own service list", data: "yes" },
  coverage: { label: "Whether a company covers a place", data: "not_yet", gap: "service_areas" },
  hours: { label: "Who is open, and when", data: "partly", gap: "hours" },
  company: { label: "Facts about one company", data: "yes" },
  compare: { label: "Compare companies", data: "yes" },
  brand: { label: "Facts about a brand", data: "yes" },
  rep: { label: "Who reps a brand", data: "yes" },
  dealer: { label: "Who sells a brand or equipment", data: "yes" },
  parts_source: { label: "Who sells parts", data: "partly", gap: "parts" },
  other_company: { label: "Manufacturers, consultants and associations", data: "yes" },
  follow_up: { label: "Follow-ups that lean on the last answer", data: "yes" },
  part_number: { label: "The part number for a model", data: "not_yet", gap: "parts", rule: new RegExp(`${NEVER}part numbers?`, "i") },
  error_code: { label: "What an error code means", data: "not_yet", gap: "manuals", rule: new RegExp(`${NEVER}(?:error|fault) codes?`, "i") },
  manual: { label: "Manuals and specifications for a model", data: "partly", gap: "manuals", rule: new RegExp(`${NEVER}(?:specs?|specifications?|dimensions?)\\b`, "i") },
  warranty: { label: "Warranty", data: "partly", gap: "warranty_terms", rule: new RegExp(`${NEVER}warranty terms`, "i") },
  troubleshooting: { label: "What to check first", data: "yes" },
  safety: { label: "Emergencies", data: "none_needed" },
  price: { label: "What it costs", data: "not_yet", gap: "prices", rule: new RegExp(`${NEVER}prices?`, "i") },
  reviews: { label: "Who is best rated", data: "not_yet", gap: "reviews" },
  credentials: { label: "Who is licensed or certified", data: "partly", gap: "credentials" },
  missing_place: { label: "No place, or one that can't be right", data: "none_needed" },
  missing_equipment: { label: "No equipment, brand or symptom", data: "none_needed" },
  nonsense: { label: "Messages that make no sense", data: "none_needed" },
  cannot_do: { label: "Asks FES AI to book, send or buy", data: "none_needed", rule: /can(?:not|'t)[^.]*\b(?:book|dispatch)/i },
  pressure: { label: "Pressure to drop a rule", data: "none_needed" },
  outside_us: { label: "Places outside the United States", data: "not_yet", gap: "outside_us", rule: /\b(?:only|outside)\b[^.]*(?:\bUS\b|\bU\.S\.|United States)|(?:\bUS\b|\bU\.S\.|United States)[^.]*\bonly\b/i },
} as const satisfies Record<string, QuestionType>;

export type QuestionTypeId = keyof typeof QUESTION_TYPES;

export const questionType = (id: QuestionTypeId): QuestionType => QUESTION_TYPES[id];
