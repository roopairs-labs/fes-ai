import { v, type Infer } from "convex/values";

import { PERMISSIONS, roleAtLeast, type Role } from "../membership/permissions";

/* Service requests: a team member records that a Service Company should be
   called about a piece of equipment. Recording is all it does today; nothing
   here sends the request to the company. Pure helpers live here so the UI
   and the bun tests share the same rules as the mutations. */

export const SERVICE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "contacted",
  "scheduled",
  "completed",
  "cancelled",
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

export const SERVICE_REQUEST_URGENCIES = ["emergency", "today", "this_week", "flexible"] as const;
export type ServiceRequestUrgency = (typeof SERVICE_REQUEST_URGENCIES)[number];

export const serviceRequestStatusValidator = v.union(
  v.literal("draft"),
  v.literal("submitted"),
  v.literal("contacted"),
  v.literal("scheduled"),
  v.literal("completed"),
  v.literal("cancelled"),
);

export const serviceRequestUrgencyValidator = v.union(
  v.literal("emergency"),
  v.literal("today"),
  v.literal("this_week"),
  v.literal("flexible"),
);

export const serviceRequestCompanyValidator = v.object({
  slug: v.optional(v.string()),
  name: v.string(),
  phone: v.optional(v.string()),
  source: v.union(v.literal("fes"), v.literal("locator")),
  sourceLabel: v.optional(v.string()),
});
export type ServiceRequestCompany = Infer<typeof serviceRequestCompanyValidator>;

export const statusHistoryEntryValidator = v.object({
  status: serviceRequestStatusValidator,
  at: v.number(),
  by: v.string(),
  note: v.optional(v.string()),
});

/** What `create` accepts: the workspace and key the form was opened with,
 *  plus everything the person typed or the card supplied. */
export const serviceRequestInputFields = {
  workspaceId: v.id("workspaces"),
  requestKey: v.string(),
  threadId: v.optional(v.id("threads")),
  company: serviceRequestCompanyValidator,
  equipment: v.string(),
  brand: v.optional(v.string()),
  model: v.optional(v.string()),
  problem: v.string(),
  urgency: serviceRequestUrgencyValidator,
  siteName: v.optional(v.string()),
  zip: v.string(),
  contactName: v.string(),
  contactPhone: v.string(),
};

export type ServiceRequestInput = {
  company: ServiceRequestCompany;
  equipment: string;
  brand?: string;
  model?: string;
  problem: string;
  urgency: ServiceRequestUrgency;
  siteName?: string;
  zip: string;
  contactName: string;
  contactPhone: string;
};

/** Two tabs choosing another job from the same receipt must open the same next job. */
export function nextServiceJobKey(receiptKey: string): string | null {
  const match = /^(svc_[0-9a-f]{48}_)([0-9]{8})$/.exec(receiptKey);
  if (!match || match[2] === "99999999") return null;
  return match[1] + String(Number(match[2]) + 1).padStart(8, "0");
}

export const LIMITS = {
  companyName: 120,
  companyPhone: 120,
  // As long as FES Directory lets one be (fes/tools.ts).
  companySlug: 200,
  sourceLabel: 500,
  equipment: 120,
  brand: 80,
  model: 80,
  problemMin: 5,
  problem: 2000,
  siteName: 120,
  contactName: 120,
  contactPhone: 40,
  note: 500,
} as const;

export const URGENCY_LABELS: Record<ServiceRequestUrgency, string> = {
  emergency: "Emergency",
  today: "Today",
  this_week: "This week",
  flexible: "Flexible",
};

export const STATUS_LABELS: Record<ServiceRequestStatus, string> = {
  draft: "Draft",
  submitted: "Submitted",
  contacted: "Contacted",
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
};

const ZIP = /^\d{5}(-\d{4})?$/;

function trimOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Text cut to fit, ending after a whole word or listed name. */
function cutToFit(text: string, max: number, between: string): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const end = room.lastIndexOf(between);
  // With nowhere to cut, never keep half an emoji: it isn't valid text to store.
  const kept = end > 0 ? room.slice(0, end).replace(/[\s,]+$/, "") : room.replace(/[\uD800-\uDBFF]$/, "");
  return `${kept}…`;
}

/** The company comes from the card, and the form has no field to shorten it in,
 *  so long details are made to fit instead of refused. Part of an id or a phone
 *  number would lead somewhere else, so one that is too long is left out. */
function fitCompany(company: ServiceRequestCompany): ServiceRequestCompany {
  const slug = trimOptional(company.slug);
  const phone = trimOptional(company.phone);
  const sourceLabel = trimOptional(company.sourceLabel);
  return {
    name: cutToFit(company.name.trim(), LIMITS.companyName, " "),
    source: company.source,
    ...(slug && slug.length <= LIMITS.companySlug ? { slug } : {}),
    ...(phone && phone.length <= LIMITS.companyPhone ? { phone } : {}),
    ...(sourceLabel ? { sourceLabel: cutToFit(sourceLabel, LIMITS.sourceLabel, ", ") } : {}),
  };
}

/** Trims every field and returns the first problem, field by field. */
export function normalizeServiceRequest(input: ServiceRequestInput):
  | { ok: true; value: ServiceRequestInput }
  | { ok: false; field: string; message: string } {
  const value: ServiceRequestInput = {
    company: fitCompany(input.company),
    equipment: input.equipment.trim(),
    problem: input.problem.trim(),
    urgency: input.urgency,
    zip: input.zip.trim(),
    contactName: input.contactName.trim(),
    contactPhone: input.contactPhone.trim(),
    ...(trimOptional(input.brand) ? { brand: trimOptional(input.brand) } : {}),
    ...(trimOptional(input.model) ? { model: trimOptional(input.model) } : {}),
    ...(trimOptional(input.siteName) ? { siteName: trimOptional(input.siteName) } : {}),
  };

  const checks: [string, string | undefined, number, number, string][] = [
    ["company.name", value.company.name, 1, LIMITS.companyName, "Service Company name"],
    ["equipment", value.equipment, 1, LIMITS.equipment, "Equipment"],
    ["brand", value.brand, 0, LIMITS.brand, "Brand"],
    ["model", value.model, 0, LIMITS.model, "Model"],
    ["problem", value.problem, LIMITS.problemMin, LIMITS.problem, "Problem"],
    ["siteName", value.siteName, 0, LIMITS.siteName, "Site name"],
    ["contactName", value.contactName, 1, LIMITS.contactName, "Contact name"],
    ["contactPhone", value.contactPhone, 1, LIMITS.contactPhone, "Contact phone"],
  ];
  for (const [field, text, min, max, label] of checks) {
    const length = text?.length ?? 0;
    if (min > 0 && length < min) {
      return {
        ok: false,
        field,
        message: min === 1 ? `${label} is required.` : `${label} needs at least ${min} characters.`,
      };
    }
    if (length > max) return { ok: false, field, message: `${label} can be at most ${max} characters.` };
  }
  if (!ZIP.test(value.zip)) return { ok: false, field: "zip", message: "ZIP should be 5 digits." };
  if ((value.contactPhone.match(/\d/g)?.length ?? 0) < 7) {
    return { ok: false, field: "contactPhone", message: "Contact phone needs at least 7 digits." };
  }
  return { ok: true, value };
}

export type TeamRole = Role;

/** A request's status history stops growing here, so a long-lived request
 *  (or a scripted toggle loop) can't push its row toward the 1 MiB document
 *  limit, where every later write would fail. An open request at the cap can
 *  still be closed once, so the most a row holds is 101 entries; with
 *  500-character notes that stays far below the limit. */
export const MAX_STATUS_HISTORY = 100;
export const STATUS_HISTORY_FULL_MESSAGE =
  "This request has too many status changes to save another. Mark it Completed or Cancelled, or start a new request for this job.";

export const TERMINAL_STATUSES: readonly ServiceRequestStatus[] = ["completed", "cancelled"];

/** Who may move a request to a new status. The creator and admins+ may;
 *  a finished or cancelled request only reopens for admins+. Nobody moves a
 *  submitted request back to draft. */
export function statusChangeProblem({
  role,
  isCreator,
  from,
  to,
}: {
  role: TeamRole;
  isCreator: boolean;
  from: ServiceRequestStatus;
  to: ServiceRequestStatus;
}): string | null {
  if (!roleAtLeast(role, PERMISSIONS.requests[isCreator ? "updateOwn" : "updateOthers"])) {
    return "Only the person who made this request or an admin can change it.";
  }
  if (to === "draft") return "A request can't go back to draft.";
  if (from === to) return "The request already has that status.";
  if (TERMINAL_STATUSES.includes(from) && !roleAtLeast(role, PERMISSIONS.requests.reopen)) {
    return "Only an admin can reopen a finished or cancelled request.";
  }
  return null;
}

type HistoryEntry = { status: ServiceRequestStatus; by: string; note?: string };

/** A request's version is its status history length: every change appends
 *  exactly one entry, so the count moves even when the status goes away and
 *  back. A status change names the version it was made against. */
export function requestRevision(row: { statusHistory: readonly unknown[] }): number {
  return row.statusHistory.length;
}

/** Whether a status change still applies to the row as it is now.
 *  - `apply`: the caller acted on the current version.
 *  - `replay`: the caller's own identical change is already the latest entry
 *    (a retry after a lost response); report success, write nothing.
 *  - `stale`: someone changed the request after the caller loaded it.
 *  - `reload`: an old tab sent no version and the row has moved since it was
 *    created, so there is no telling what the caller saw. A row still at its
 *    first entry is unambiguous: any tab that showed it saw that version. */
export function statusChangeVersion({
  history,
  expected,
  to,
  by,
  note,
}: {
  history: readonly HistoryEntry[];
  expected: number | undefined;
  to: ServiceRequestStatus;
  by: string;
  note: string | undefined;
}): "apply" | "replay" | "stale" | "reload" {
  const current = history.length;
  if (expected === undefined) return current <= 1 ? "apply" : "reload";
  if (expected === current) return "apply";
  const last = history[current - 1];
  if (expected === current - 1 && last && last.status === to && last.by === by && last.note === note) {
    return "replay";
  }
  return "stale";
}
