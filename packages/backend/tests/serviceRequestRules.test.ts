import { describe, expect, test } from "bun:test";

import {
  normalizeServiceRequest,
  statusChangeProblem,
  type ServiceRequestInput,
} from "../convex/serviceRequests/validators";

const base: ServiceRequestInput = {
  company: { name: " Bay Cold ", source: "locator", phone: " ", sourceLabel: "Listed by True" },
  equipment: "Ice machine",
  problem: "Not making ice.",
  urgency: "flexible",
  zip: "94122-1234",
  contactName: "Jo",
  contactPhone: "(415) 555-0199",
};

describe("service request rules", () => {
  test("trims fields and drops blank optional ones", () => {
    const out = normalizeServiceRequest({ ...base, brand: "  ", model: " KM-500 " });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.company).toEqual({ name: "Bay Cold", source: "locator", sourceLabel: "Listed by True" });
    expect(out.value.brand).toBeUndefined();
    expect(out.value.model).toBe("KM-500");
  });

  test("names the first bad field", () => {
    expect(normalizeServiceRequest({ ...base, contactName: " " })).toMatchObject({ ok: false, field: "contactName" });
    expect(normalizeServiceRequest({ ...base, zip: "ABCDE" })).toMatchObject({ ok: false, field: "zip" });
    expect(normalizeServiceRequest({ ...base, problem: "x".repeat(2001) })).toMatchObject({ ok: false, field: "problem" });
  });

  test("status changes: creator or admin, never back to draft, terminal reopens for admins", () => {
    expect(statusChangeProblem({ role: "member", isCreator: false, from: "submitted", to: "contacted" })).toMatch(/^Only/);
    expect(statusChangeProblem({ role: "member", isCreator: true, from: "submitted", to: "contacted" })).toBeNull();
    expect(statusChangeProblem({ role: "admin", isCreator: false, from: "submitted", to: "scheduled" })).toBeNull();
    expect(statusChangeProblem({ role: "owner", isCreator: false, from: "submitted", to: "draft" })).toMatch(/draft/);
    expect(statusChangeProblem({ role: "member", isCreator: true, from: "completed", to: "submitted" })).toMatch(/reopen/);
    expect(statusChangeProblem({ role: "admin", isCreator: false, from: "cancelled", to: "submitted" })).toBeNull();
    expect(statusChangeProblem({ role: "admin", isCreator: false, from: "contacted", to: "contacted" })).toMatch(/already/);
  });
});
