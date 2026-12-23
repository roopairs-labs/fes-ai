"use client";

import { useSyncExternalStore } from "react";
import type { CompanyProfileResult } from "@whirl/backend/convex/fes/actions";
import type { CompanyLocation, FesToolOutput } from "@whirl/backend/convex/fes/schemas";

/* FES listing cards don't carry coordinates yet, so the results map looks
   each Service Company's locations up from its profile (get_company) once
   and keeps them here. The profile rides along, so "Open profile" from the
   map or list paints at once instead of loading again.

   Module-level, so it is bounded: oldest settled entries are dropped past
   MAX_ENTRIES. Failed lookups are kept only until the next request, which
   tries them again. */

type Profile = FesToolOutput<"get_company">;

export type CompanyLocations =
  | { status: "loading" }
  | { status: "ready"; locations: CompanyLocation[]; profile: Profile }
  | { status: "failed" };

export type LoadCompany = (args: { slug: string }) => Promise<CompanyProfileResult>;

const MAX_ENTRIES = 200;
const CONCURRENCY = 4;

let entries: ReadonlyMap<string, CompanyLocations> = new Map();
const listeners = new Set<() => void>();

function write(updates: [string, CompanyLocations][]) {
  const next = new Map(entries);
  for (const [slug, entry] of updates) {
    next.delete(slug);
    next.set(slug, entry);
  }
  for (const [slug, entry] of next) {
    if (next.size <= MAX_ENTRIES) break;
    if (entry.status !== "loading") next.delete(slug);
  }
  entries = next;
  for (const listener of listeners) listener();
}

/** Look up every slug that isn't known (or failed last time). */
export function requestCompanyLocations(slugs: string[], load: LoadCompany): void {
  const wanted = [...new Set(slugs)].filter((slug) => {
    const entry = entries.get(slug);
    return !entry || entry.status === "failed";
  });
  if (wanted.length === 0) return;
  write(wanted.map((slug) => [slug, { status: "loading" }]));

  const queue = [...wanted];
  const worker = async () => {
    for (let slug = queue.shift(); slug !== undefined; slug = queue.shift()) {
      write([[slug, await lookUp(slug, load)]]);
    }
  };
  for (let i = 0; i < Math.min(CONCURRENCY, wanted.length); i++) void worker();
}

async function lookUp(slug: string, load: LoadCompany): Promise<CompanyLocations> {
  try {
    const result = await load({ slug });
    if (!result.ok) return { status: "failed" };
    return { status: "ready", locations: result.profile.locations, profile: result.profile };
  } catch {
    return { status: "failed" };
  }
}

export function useCompanyLocations(): ReadonlyMap<string, CompanyLocations> {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => entries,
    /* Lookups only run in the browser, so on the server this stays empty. */
    () => entries,
  );
}

/** A loaded profile, if the map already fetched it. */
export function cachedCompanyProfile(slug: string): Profile | undefined {
  const entry = entries.get(slug);
  return entry?.status === "ready" ? entry.profile : undefined;
}

/** Test hook: start from an empty cache. */
export function resetCompanyLocations(): void {
  entries = new Map();
}
