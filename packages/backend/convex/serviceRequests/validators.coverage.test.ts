import { describe, expect, test } from "vitest";

import { nextServiceJobKey, normalizeServiceRequest, type ServiceRequestInput } from "./validators";

const request: ServiceRequestInput = {
  company: { name: "Bay Cold Service", source: "fes" },
  equipment: "Walk-in cooler",
  problem: "Box is at 48F and climbing.",
  urgency: "today",
  zip: "94122",
  contactName: "Jo Manager",
  contactPhone: "415-555-0199",
};

function withField(field: string, text: string): ServiceRequestInput {
  const [name, companyField] = field.split(".");
  return companyField
    ? { ...request, company: { ...request.company, [companyField]: text } }
    : { ...request, [name]: text };
}

describe("the next job from the same card", () => {
  const card = `svc_${"0a".repeat(24)}_`;

  test("counts up and keeps the number at eight digits", () => {
    expect(nextServiceJobKey(`${card}00000009`)).toBe(`${card}00000010`);
  });

  test.each([
    ["the last job number", `${card}99999999`],
    ["a key that came from a form", "form-key-00000001"],
    ["a job number that is too short", `${card}0000001`],
  ])("there is none after %s", (_label, key) => {
    expect(nextServiceJobKey(key)).toBeNull();
  });
});

describe("what a request form accepts", () => {
  test.each([
    ["company.name", 120, "Service Company name"],
    ["company.phone", 40, "Service Company phone"],
    ["equipment", 120, "Equipment"],
    ["brand", 80, "Brand"],
    ["model", 80, "Model"],
    ["problem", 2000, "Problem"],
    ["siteName", 120, "Site name"],
    ["contactName", 120, "Contact name"],
    ["contactPhone", 40, "Contact phone"],
  ])("%s takes up to %d characters", (field, max, label) => {
    expect(normalizeServiceRequest(withField(field, "5".repeat(max)))).toMatchObject({ ok: true });
    expect(normalizeServiceRequest(withField(field, "5".repeat(max + 1)))).toEqual({
      ok: false,
      field,
      message: `${label} can be at most ${max} characters.`,
    });
  });

  test.each([
    ["company.name", "Service Company name is required."],
    ["equipment", "Equipment is required."],
    ["contactName", "Contact name is required."],
    ["contactPhone", "Contact phone is required."],
  ])("%s can't be blank", (field, message) => {
    expect(normalizeServiceRequest(withField(field, "   "))).toEqual({ ok: false, field, message });
  });

  test("one character is enough for a name, and five for the problem", () => {
    for (const field of ["company.name", "equipment", "contactName"]) {
      expect(normalizeServiceRequest(withField(field, "J"))).toMatchObject({ ok: true });
    }
    expect(normalizeServiceRequest(withField("problem", "Leaks"))).toMatchObject({ ok: true });
    expect(normalizeServiceRequest(withField("problem", " Leak "))).toEqual({
      ok: false,
      field: "problem",
      message: "Problem needs at least 5 characters.",
    });
  });

  test("a contact phone needs seven digits, however it is written", () => {
    for (const phone of ["ask for Jo", "555-012"]) {
      expect(normalizeServiceRequest(withField("contactPhone", phone))).toEqual({
        ok: false,
        field: "contactPhone",
        message: "Contact phone needs at least 7 digits.",
      });
    }
    expect(normalizeServiceRequest(withField("contactPhone", "555-0123"))).toMatchObject({ ok: true });
  });

  test("a ZIP is five digits, with an optional full four digit extension", () => {
    for (const zip of ["941223", "94122-12", "9412A"]) {
      expect(normalizeServiceRequest(withField("zip", zip))).toMatchObject({ ok: false, field: "zip" });
    }
    expect(normalizeServiceRequest(withField("zip", " 94122-1234 "))).toMatchObject({
      ok: true,
      value: { zip: "94122-1234" },
    });
  });
});
