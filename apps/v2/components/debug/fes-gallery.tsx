"use client";

import { ArtifactPanel } from "@/components/thread/artifacts/artifact-panel";
import { CompanyProfileView } from "@/components/thread/fes/company-panel";
import { PhaseCards } from "@/components/thread/phase-cards";
import {
  FES_EMPTY_PROFILE_FIXTURE,
  FES_FIXTURES,
  FES_PROFILE_FIXTURE,
} from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { STORE_SEARCH_FIXTURES } from "@/test/fixtures/store-search";

const FIXTURES = [...FES_FIXTURES, ...LOCATOR_FIXTURES, ...STORE_SEARCH_FIXTURES];

const PROFILES = [
  { id: "profile-full", label: "Profile panel: full", profile: FES_PROFILE_FIXTURE },
  { id: "profile-empty", label: "Profile panel: nothing on file", profile: FES_EMPTY_PROFILE_FIXTURE },
];

/* Each state renders through PhaseCards, the same path a real reply takes,
   inside a `data-fixture` wrapper so a Playwright spec can find and
   screenshot it. The company panel opens for real from the cards. */
export function FesGallery() {
  return (
    <div className="flex h-dvh min-h-0 bg-background text-foreground">
      <main className="min-w-0 flex-1 overflow-y-auto px-6 py-8">
        <h1 className="mb-1 text-[20px]/7 font-medium">FES cards</h1>
        <p className="mb-8 text-[13px]/5 text-muted-foreground">
          {FIXTURES.length} phase states plus two profiles. Fixtures live in test/fixtures: fes.ts, fes-locator.ts and store-search.ts.
        </p>
        <div className="flex max-w-2xl flex-col gap-10">
          {FIXTURES.map((fixture) => (
            <section key={fixture.id} data-fixture={fixture.id}>
              <h2 className="mb-3 font-mono text-[11px]/4 tracking-wide text-muted-foreground uppercase">
                {fixture.label}
              </h2>
              <PhaseCards phases={[fixture.phase]} animate={false} messageTerminal />
            </section>
          ))}
          {PROFILES.map(({ id, label, profile }) => (
            <section key={id} data-fixture={id}>
              <h2 className="mb-3 font-mono text-[11px]/4 tracking-wide text-muted-foreground uppercase">
                {label}
              </h2>
              <div className="overflow-hidden rounded-2xl border border-border">
                <CompanyProfileView profile={profile} />
              </div>
            </section>
          ))}
        </div>
      </main>
      <ArtifactPanel />
    </div>
  );
}
