// Composio's 19 category names, in Composio's order, and which of them each of
// its tags belongs to. The API gives every app tags (`meta.categories`) and no
// category name. Plain data with no server imports, so the web app can read it.

export const CATALOG_CATEGORIES = [
  "Developer Tools & DevOps",
  "Collaboration & Communication",
  "AI & Machine Learning",
  "Document & File Management",
  "Productivity & Project Management",
  "CRM",
  "Entertainment & Media",
  "Education & LMS",
  "Design & Creative Tools",
  "Marketing & Social Media",
  "Scheduling & Booking",
  "E-commerce",
  "Finance & Accounting",
  "Sales & Customer Support",
  "HR & Recruiting",
  "Social Media",
  "Workflow Automation",
  "Data & Analytics",
  "Advertising & Marketing",
] as const;

export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number];

const DEV = "Developer Tools & DevOps";
const COMMS = "Collaboration & Communication";
const AI = "AI & Machine Learning";
const DOCS = "Document & File Management";
const WORK = "Productivity & Project Management";
const CRM = "CRM";
const MEDIA = "Entertainment & Media";
const LEARN = "Education & LMS";
const DESIGN = "Design & Creative Tools";
const MARKETING = "Marketing & Social Media";
const BOOKING = "Scheduling & Booking";
const SHOPS = "E-commerce";
const MONEY = "Finance & Accounting";
const SALES = "Sales & Customer Support";
const PEOPLE = "HR & Recruiting";
const SOCIAL = "Social Media";
const FLOWS = "Workflow Automation";
const DATA = "Data & Analytics";
const ADS = "Advertising & Marketing";

/** Tags that say nothing about what an app does. An app with only these is
 *  under "All toolkits" and in search, and in no category. */
export const TAGS_WITHOUT_CATEGORY: ReadonlySet<string> = new Set(["model-context-protocol", "tag1", "tag2"]);

const CATEGORIES_OF_TAG: Readonly<Record<string, readonly CatalogCategory[]>> = {
  accounting: [MONEY],
  "ads-&-conversion": [ADS],
  "ai-agents": [AI],
  "ai-assistants": [AI],
  "ai-chatbots": [AI],
  "ai-content-generation": [AI],
  "ai-document-extraction": [AI, DOCS],
  "ai-meeting-assistants": [AI],
  "ai-models": [AI],
  "ai-safety-compliance-detection": [AI],
  "ai-sales-tools": [AI, SALES],
  "ai-web-scraping": [AI, DATA],
  analytics: [DATA],
  "app-builder": [DEV],
  "artificial-intelligence": [AI],
  "audio-&-speech": [MEDIA],
  "bookmark-managers": [WORK],
  "business-intelligence": [DATA],
  calendar: [BOOKING],
  "call-tracking": [SALES],
  commerce: [SHOPS],
  communication: [COMMS],
  "company-data": [DATA],
  "contact-management": [CRM],
  "content-&-files": [DOCS],
  crm: [CRM],
  "customer-appreciation": [SALES],
  "customer-support": [SALES],
  dashboards: [DATA],
  databases: [DEV],
  "developer-tools": [DEV],
  documents: [DOCS],
  "documents-&-ocr": [DOCS],
  "drip-emails": [MARKETING],
  ecommerce: [SHOPS],
  education: [LEARN],
  email: [COMMS],
  "email-newsletters": [MARKETING],
  "event-management": [BOOKING],
  "file-management-&-storage": [DOCS],
  fitness: [MEDIA],
  "forms-&-surveys": [WORK],
  fundraising: [MONEY],
  gaming: [MEDIA],
  "hr-talent-&-recruitment": [PEOPLE],
  "human-resources": [PEOPLE],
  "images-&-design": [DESIGN],
  "internet-of-things": [DEV],
  "it-operations": [DEV],
  "legal-&-public-records": [DATA],
  "lifestyle-&-entertainment": [MEDIA],
  "market-data": [MONEY, DATA],
  marketing: [MARKETING, ADS],
  "marketing-automation": [MARKETING, FLOWS],
  "media-generation": [DESIGN, AI],
  "news-&-lifestyle": [MEDIA],
  notes: [WORK],
  notifications: [COMMS],
  "online-courses": [LEARN],
  "payment-processing": [MONEY],
  "people-&-contact-data": [SALES],
  "phone-&-sms": [COMMS],
  "places-&-weather": [DATA],
  "product-management": [WORK],
  productivity: [WORK],
  "project-management": [WORK],
  "proposal-&-invoice-management": [MONEY],
  reviews: [SALES],
  "sales-&-crm": [CRM, SALES],
  "scheduling-&-booking": [BOOKING],
  "security-&-identity-tools": [DEV],
  "seo-&-ai-visibility": [ADS],
  "server-monitoring": [DEV],
  signatures: [DOCS],
  "social-&-creator-data": [SOCIAL],
  "social-media-accounts": [SOCIAL],
  "social-media-marketing": [SOCIAL, MARKETING],
  spreadsheets: [DOCS],
  support: [SALES],
  "task-management": [WORK],
  taxes: [MONEY],
  "team-chat": [COMMS],
  "team-collaboration": [COMMS],
  "time-tracking-software": [WORK],
  "transactional-email": [COMMS],
  transcription: [AI],
  "url-shortener": [MARKETING],
  "video-&-audio": [MEDIA],
  "video-conferencing": [COMMS],
  "video-generation": [DESIGN, AI],
  "web-scraping-&-browser": [DATA],
  "web-search-&-research": [DATA],
  webinars: [COMMS],
  "website-&-app-building": [DEV],
  "website-builders": [DEV],
};

/** "Ads & Conversion" and "ads-&-conversion" are the same tag. */
export function tagId(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, "-");
}

export function isKnownTag(tag: string): boolean {
  return TAGS_WITHOUT_CATEGORY.has(tag) || Object.hasOwn(CATEGORIES_OF_TAG, tag);
}

/** The categories an app with these tags sits in, each once, in Composio's
 *  order. Empty when none of its tags says what it does. */
export function categoriesOf(tags: readonly string[]): CatalogCategory[] {
  const found = new Set(tags.flatMap((tag) => (Object.hasOwn(CATEGORIES_OF_TAG, tag) ? CATEGORIES_OF_TAG[tag]! : [])));
  return CATALOG_CATEGORIES.filter((category) => found.has(category));
}
