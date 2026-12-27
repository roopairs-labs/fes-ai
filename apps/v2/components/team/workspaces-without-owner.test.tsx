// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { internal } from "@whirl/backend/convex/_generated/api";
import type { UsePaginatedQueryReturnType } from "convex/react";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

import { teamApi, type WorkspaceOption, type WorkspaceWithoutOwner } from "@/lib/team-api";
import { mountInTest } from "./mount-in-test";
import { companyChoices } from "./team-parts";

/** What the server has answered so far, while a test sets it. */
let pages: UsePaginatedQueryReturnType<typeof teamApi.listWithoutOwnerPage> | null = null;
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  usePaginatedQuery: (...args: Parameters<typeof convex.usePaginatedQuery>) => pages ?? convex.usePaginatedQuery(...args),
}));

const { appointOwnerCommand, personLabel, WithoutOwnerPanel, WorkspacesWithoutOwner } = await import(
  "./workspaces-without-owner"
);

type PersonLeft = WorkspaceWithoutOwner["people"][number];

const person = (fields: Partial<PersonLeft> = {}): PersonLeft => ({
  membershipId: "m1" as PersonLeft["membershipId"],
  name: "Bob Lee",
  email: "bob@acme.test",
  role: "admin",
  ...fields,
});

const acme = (people: PersonLeft[]): WorkspaceWithoutOwner => ({
  workspaceId: "w1" as WorkspaceWithoutOwner["workspaceId"],
  name: "Acme HVAC",
  people,
});

function panel(people: PersonLeft[]) {
  const markup = renderToStaticMarkup(<WithoutOwnerPanel workspaces={[acme(people)]} />);
  return { markup, text: markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
}

describe("workspaces without an owner", () => {
  test("each says how many people are left and who could take over", () => {
    const { markup, text } = panel([person(), person({ membershipId: "m2" as never, name: null, email: "cat@acme.test", role: "member" })]);
    expect(text).toContain("Acme HVAC No owner 2 people");
    expect(markup).toContain('aria-label="New owner of Acme HVAC"');
    expect(text).toContain("Choose the new owner bob@acme.test, Admin (Bob Lee) cat@acme.test, Member");
    // The command is for one person, so it waits until one is chosen.
    expect(text).not.toContain("Copy command");
  });

  test("the number of people is right for one, and open-ended where the server stops counting", () => {
    expect(panel([person()]).text).toContain("No owner 1 person ");
    expect(panel(Array.from({ length: 50 }, (_, i) => person({ membershipId: `m${i}` as never }))).text).toContain("50+ people");
  });

  test("someone without a name or an address can still be told apart by what we have", () => {
    expect(personLabel(person({ email: null }))).toBe("Email not known, Admin (Bob Lee)");
    expect(personLabel(person({ name: null, email: null, role: "member" }))).toBe("Email not known, Member");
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

describe("finding them", () => {
  const loadMore = mock((_count: number) => {});
  beforeEach(() => loadMore.mockClear());
  afterEach(() => {
    pages = null;
  });

  test("every page is asked for, one after the other", async () => {
    pages = { results: [], status: "LoadingFirstPage", isLoading: true, loadMore };
    const section = await mountInTest(<WorkspacesWithoutOwner />);
    const answer = async (status: "CanLoadMore" | "LoadingMore" | "Exhausted") => {
      const isLoading = status === "LoadingMore";
      pages = { results: [], status, isLoading, loadMore } as typeof pages;
      await section.render(<WorkspacesWithoutOwner />);
      return loadMore.mock.calls.length;
    };
    expect(await answer("CanLoadMore")).toBe(1);
    expect(await answer("LoadingMore")).toBe(1);
    expect(await answer("CanLoadMore")).toBe(2);
    expect(await answer("LoadingMore")).toBe(2);
    expect(await answer("Exhausted")).toBe(2);
    await section.unmount();
  });

  test("the section is only there when one is found", () => {
    const section = () => renderToStaticMarkup(<WorkspacesWithoutOwner />);
    pages = { results: [], status: "Exhausted", isLoading: false, loadMore };
    expect(section()).toBe("");
    pages = { results: [acme([person()])], status: "Exhausted", isLoading: false, loadMore };
    expect(section()).toContain("Acme HVAC");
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
