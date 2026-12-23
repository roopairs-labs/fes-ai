"use client";

import { useSyncExternalStore } from "react";
import type { CompanyProfileResult } from "@whirl/backend/convex/fes/actions";
import type { CompanyLocation, FesToolOutput } from "@whirl/backend/convex/fes/schemas";

/* FES listing cards don't carry coordinates yet, so the results map looks
   each Service Company's locations up from its profile (get_company) once
   and keeps them here. The profile rides along, so "Open profile" from the
   map or list paints at once instead of loading again.

   One queue for the whole app: at most CONCURRENCY lookups run at a time,
   however many lists and maps ask. A view retains the slugs it shows while
   it is mounted; retained entries are never evicted, and when the last
   view that wanted a queued slug goes away the slug leaves the queue.
   Module-level, so it is bounded: the oldest settled, unretained entries
   are dropped past MAX_ENTRIES. Failed lookups stay "failed" (shown with a
   retry) until asked again. */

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
const retained = new Map<string, number>();
const queue: string[] = [];
let active = 0;
let lastLoad: LoadCompany | null = null;

function write(updates: [string, CompanyLocations | null][]) {
  const next = new Map(entries);
  for (const [slug, entry] of updates) {
    next.delete(slug);
    if (entry) next.set(slug, entry);
  }
  for (const [slug, entry] of next) {
    if (next.size <= MAX_ENTRIES) break;
    if (entry.status !== "loading" && !retained.has(slug)) next.delete(slug);
  }
  entries = next;
  for (const listener of listeners) listener();
}

function pump(load: LoadCompany) {
  while (active < CONCURRENCY && queue.length > 0) {
    const slug = queue.shift()!;
    active++;
    void lookUp(slug, load).then((entry) => {
      active--;
      write([[slug, entry]]);
      pump(load);
    });
  }
}

/**
 * Look up every slug that isn't known (or failed last time), through the one shared queue,
 * and keep these slugs while the caller shows them. Call the returned release when the view
 * goes away: its slugs become evictable and any it alone was waiting on leave the queue.
 */
export function requestCompanyLocations(slugs: string[], load: LoadCompany): () => void {
  lastLoad = load;
  const unique = [...new Set(slugs)];
  for (const slug of unique) retained.set(slug, (retained.get(slug) ?? 0) + 1);
  const wanted = unique.filter((slug) => {
    const entry = entries.get(slug);
    return !entry || entry.status === "failed";
  });
  if (wanted.length > 0) {
    queue.push(...wanted);
    write(wanted.map((slug) => [slug, { status: "loading" }]));
    pump(load);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const dropped: [string, null][] = [];
    for (const slug of unique) {
      const count = (retained.get(slug) ?? 1) - 1;
      if (count > 0) {
        retained.set(slug, count);
        continue;
      }
      retained.delete(slug);
      const queued = queue.indexOf(slug);
      if (queued >= 0) {
        queue.splice(queued, 1);
        dropped.push([slug, null]);
      }
    }
    if (dropped.length > 0) write(dropped);
  };
}

/** Ask again for one company whose lookup failed (the row's "Try again"). */
export function retryCompanyLocation(slug: string): void {
  if (!lastLoad || entries.get(slug)?.status !== "failed") return;
  const load = lastLoad;
  queue.push(slug);
  write([[slug, { status: "loading" }]]);
  pump(load);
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

/** Test hook: the current entry for one slug. */
export function companyLocationEntry(slug: string): CompanyLocations | undefined {
  return entries.get(slug);
}

/** Test hook: start from an empty cache. */
export function resetCompanyLocations(): void {
  entries = new Map();
  retained.clear();
  queue.length = 0;
  active = 0;
  lastLoad = null;
}
