import { describe, expect, test } from "bun:test";

import { SLUG_MAX_LENGTH } from "../convex/fes/tools";
import {
  LIMITS,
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

  test("long company details never block a request: nobody can edit them in the form", () => {
    const company = (over: Partial<ServiceRequestInput["company"]>) => {
      const out = normalizeServiceRequest({ ...base, company: { name: "Bay Cold", source: "fes", ...over } });
      if (!out.ok) throw new Error(out.message);
      expect(normalizeServiceRequest(out.value)).toEqual(out);
      return out.value.company;
    };
    // A Listed by line has room for about 30 names. Longer text is cut after a
    // whole word or name, and shows it.
    const listedBy = (count: number) =>
      `Listed by ${Array.from({ length: count }, (_, i) => `Brand Number ${i + 1}`).join(", ")}`;
    expect(company({ sourceLabel: listedBy(25) }).sourceLabel).toBe(listedBy(25));
    expect(company({ sourceLabel: listedBy(60) }).sourceLabel).toBe(`${listedBy(29)}…`);
    expect(company({ name: "Commercial Kitchen Repair ".repeat(6) }).name).toBe(
      `${"Commercial Kitchen Repair ".repeat(4)}Commercial…`,
    );
    expect(company({ name: "🧊".repeat(90) }).name).toBe(`${"🧊".repeat(59)}…`);
    // An id or a phone number is whole or absent, never cut.
    expect(LIMITS.companySlug).toBe(SLUG_MAX_LENGTH);
    expect(company({ slug: "a".repeat(200) }).slug).toHaveLength(200);
    expect(company({ slug: "a".repeat(201) })).not.toHaveProperty("slug");
    const phone = "800-555-0100 ext. 12 (24 hour emergency dispatch)";
    expect(company({ phone }).phone).toBe(phone);
    expect(company({ phone: phone.repeat(3) })).not.toHaveProperty("phone");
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
