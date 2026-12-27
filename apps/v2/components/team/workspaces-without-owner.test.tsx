// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { internal } from "@whirl/backend/convex/_generated/api";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

import type { WorkspaceOption, WorkspaceWithoutOwner } from "@/lib/team-api";
import { companyChoices } from "./team-parts";
import { appointOwnerCommand, personLabel, WithoutOwnerPanel } from "./workspaces-without-owner";

type PersonLeft = WorkspaceWithoutOwner["people"][number];

const person = (fields: Partial<PersonLeft> = {}): PersonLeft => ({
  membershipId: "m1" as PersonLeft["membershipId"],
  name: "Bob Lee",
  email: "bob@acme.test",
  role: "admin",
  ...fields,
});

function panel(people: PersonLeft[]) {
  const workspaceId = "w1" as WorkspaceWithoutOwner["workspaceId"];
  const markup = renderToStaticMarkup(<WithoutOwnerPanel workspaces={[{ workspaceId, name: "Acme HVAC", people }]} />);
  return { markup, text: markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
}

describe("workspaces without an owner", () => {
  test("each says how many people are left and who could take over", () => {
    const { markup, text } = panel([person(), person({ membershipId: "m2" as never, name: null, email: "cat@acme.test", role: "member" })]);
    expect(text).toContain("Acme HVAC No owner 2 people");
    expect(markup).toContain('aria-label="New owner of Acme HVAC"');
    expect(text).toContain("Choose the new owner Bob Lee (bob@acme.test), Admin cat@acme.test, Member");
    // The command is for one person, so it waits until one is chosen.
    expect(text).not.toContain("Copy command");
  });

  test("the number of people is right for one, and open-ended where the server stops counting", () => {
    expect(panel([person()]).text).toContain("No owner 1 person ");
    expect(panel(Array.from({ length: 50 }, (_, i) => person({ membershipId: `m${i}` as never }))).text).toContain("50+ people");
  });

  test("someone without a name or an address can still be told apart by what we have", () => {
    expect(personLabel(person({ email: null }))).toBe("Bob Lee, Admin");
    expect(personLabel(person({ name: null, email: null, role: "member" }))).toBe("Name not known, Member");
  });

  test("the command names the function, the seat and this deployment", () => {
    const command = (convexUrl: string) => appointOwnerCommand("m1", convexUrl);
    const name = getFunctionName(internal.membership.accountEvents.appointOwner);
    expect(command("https://brave-otter-123.convex.cloud")).toBe(
      `npx convex run --deployment brave-otter-123 ${name} '{"membershipId":"m1"}'`,
    );
    expect(command("https://brave-otter-123.eu-west-1.convex.cloud")).toContain("--deployment brave-otter-123 ");
    // Never a guess: a local database or our own domain has to be filled in by hand.
    for (const url of ["http://127.0.0.1:3210", "https://api.fes.test", ""]) {
      expect(command(url)).toContain("--deployment <name> ");
    }
  });
});

describe("the companies an access request can be approved into", () => {
  const company = (name: string, fields: Partial<WorkspaceOption> = {}): WorkspaceOption => ({
    workspaceId: name as unknown as WorkspaceOption["workspaceId"],
    name,
    kind: "company",
    hasOwner: true,
    ownerEmail: `owner@${name.toLowerCase()}.test`,
    memberCount: 3,
    memberCountCapped: false,
    createdAt: 1,
    ...fields,
  });

  test("the ones that lost their owner come first and say so, and empty ones say that instead", () => {
    const choices = companyChoices([
      company("Newest"),
      company("Left", { hasOwner: false, ownerEmail: null, memberCount: 0 }),
      company("Roopairs", { kind: "platform" }),
      company("Acme", { hasOwner: false, ownerEmail: null }),
      company("Beta", { hasOwner: false, ownerEmail: null }),
      company("Oldest", { ownerEmail: null }),
    ]);
    expect(choices.map(({ label }) => label)).toEqual([
      "Acme (No owner)",
      "Beta (No owner)",
      "Newest (owner@newest.test)",
      "Left (Empty)",
      "Oldest",
    ]);
  });
});
