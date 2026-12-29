/* The parts of an answer the cards read, as the contract shapes them. A value
   only gets these types after check.ts has held it to the contract. */

export type Source = { name: string; url: string; locator: string | null };

export type Dated<T> = { value: T; source: Source; checkedAt: string };

export type AskFor =
  | "brand"
  | "model"
  | "serial"
  | "voltage"
  | "phase"
  | "gasType"
  | "configuration"
  | "revision"
  | "manufacturedOn"
  | "quantity"
  | "query"
  | "other";

export type Settled<T> =
  | ({ certainty: "confirmed" } & Dated<T>)
  | { certainty: "unknown"; reason: string; claims?: Dated<T>[] };

export type Option<T> = { label: string; when: Condition[]; answer: Settled<T> };

export type Answer<T> =
  | Settled<T>
  | { certainty: "depends_on"; question: string; askFor: AskFor; options: Option<T>[] };

export type EquipmentRef = { id: string; brand: { name: string }; model: string; name: string | null };

export type PartRef = { id: string; brand: { name: string }; partNumber: string; name: string | null };

export type DocumentRef = { id: string; title: string };

export type Condition = { field: AskFor; op: "is" | "from" | "after" | "up_to" | "before"; value: string };

export type KitContents = { name: string; partNumber: string | null; quantity: number | null }[];

type Swap = { interchange: Interchange; rework: string[] };

export type Replacement =
  | ({ kind: "part"; part: PartRef; quantity: number | null } & Swap)
  | ({ kind: "kit"; part: PartRef; quantity: number | null; contents: Answer<KitContents> } & Swap)
  | ({ kind: "set"; parts: { part: PartRef; quantity: number | null }[] } & Swap)
  | { kind: "none"; why: "still_supplied" | "no_replacement" };

export type Interchange = "one_way" | "two_way" | "not_stated";

export type FittedPart = { part: PartRef; quantity: number | null; note: string | null };

export type Spec = { label: string; answer: Answer<{ text: string }> };

export type FindEquipmentOutput = {
  identified: Answer<EquipmentRef>;
  candidates: { equipment: EquipmentRef; why: string; source: Source; checkedAt: string }[];
  notes: string[];
};

export type GetEquipmentOutput = {
  equipment: EquipmentRef;
  source: Source;
  checkedAt: string;
  otherNames: { name: string; source: Source; checkedAt: string }[];
  status: Answer<string>;
  manufacturedOn: Answer<string>;
  revision: Answer<string>;
  configurations: { configuration: string; label: string | null; source: Source; checkedAt: string }[];
  specs: Spec[];
  documents: { document: DocumentRef; applies: Answer<boolean>; source: Source; checkedAt: string }[];
  notes: string[];
};

export type GetEquipmentPartsOutput = {
  equipment: EquipmentRef;
  partFits: Answer<boolean> | null;
  parts: { item: string; position: string | null; fit: Answer<FittedPart> }[];
  nextCursor: string | null;
  notes: string[];
};

export type GetPartOutput = {
  part: PartRef;
  source: Source;
  checkedAt: string;
  description: Answer<string>;
  status: Answer<string>;
  specs: Spec[];
  otherNumbers: { number: string; owner: string | null; source: Source; checkedAt: string }[];
  machines: { equipment: EquipmentRef; when: Condition[]; source: Source; checkedAt: string }[];
  moreMachines: boolean;
  notes: string[];
};

export type SearchPartsOutput = {
  identified: Answer<PartRef>;
  results: { part: PartRef; why: string; status: Answer<string>; source: Source; checkedAt: string }[];
  nextCursor: string | null;
  notes: string[];
};

export type GetReplacementsOutput = {
  part: PartRef;
  status: Answer<string>;
  replacement: Answer<Replacement>;
  chain: { from: PartRef; to: Replacement; source: Source; checkedAt: string }[];
  replaces: { from: PartRef; to: Replacement; source: Source; checkedAt: string; when: Condition[] }[];
  notes: string[];
};

export type SearchManualOutput = {
  results: {
    document: DocumentRef;
    page: number;
    printedPage: string | null;
    heading: string | null;
    excerpt: string;
    applies: Answer<boolean>;
    source: Source;
    checkedAt: string;
  }[];
  nextCursor: string | null;
  notes: string[];
};

export type GetManualPageOutput = {
  document: DocumentRef;
  page: number;
  printedPage: string | null;
  applies: Answer<boolean>;
  pageUrl: string;
  text: Answer<string>;
  nextTextOffset: number | null;
  notes: string[];
};

export type Money = { amount: string; currency: string; kind: string; packQuantity: number | null };

type OfferBase = {
  part: PartRef;
  seller: { name: string };
  condition: string;
  url: string;
  seenAt: string;
};

export type Offer =
  | (OfferBase & { freshness: "current"; staleAfter: string; price: Answer<Money>; availability: Answer<string> })
  | (OfferBase & {
      freshness: "stale";
      price: { reason: string; source: Source; checkedAt: string };
      availability: { reason: string; source: Source; checkedAt: string };
      lastSeen: { price: Money | null; availability: string | null };
    });

export type GetOffersOutput = { part: PartRef; offers: Offer[]; nextCursor: string | null; notes: string[] };
