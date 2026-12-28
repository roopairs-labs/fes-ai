import { IconPhoneFilled, IconMail } from "@tabler/icons-react";

import { profileCompany } from "@/components/requests/request-prefill";
import { RequestServiceButton } from "@/components/requests/request-service-button";
import { cn } from "@/lib/utils";
import { EvidenceIcon, EvidenceMeta, LocationRow, Row, Rows, SourcesLine } from "./company-rows";
import type { CompanyTabId, CompanyTabProps } from "./company-tabs";
import {
  COVERAGE_COPY,
  evidenceText,
  formatPhone,
  formatSeen,
  isManufacturerListing,
  mailtoHref,
  NOT_ON_FILE,
  safeHref,
  SOURCE_NOT_ON_FILE,
  telHref,
  uniqueSources,
} from "./fes-format";
import { GREEN_TEXT, SectionHead, TAP_AREA, WELL } from "./fes-ui";

const PREVIEW = 4;

function MoreLink({ to, label, onNavigate }: { to: CompanyTabId; label: string; onNavigate: CompanyTabProps["onNavigate"] }) {
  return (
    <button type="button" onClick={() => onNavigate(to)} className={cn(TAP_AREA, "mt-2 text-[12.5px]/4 coarse:before:-top-2", GREEN_TEXT)}>
      {label} →
    </button>
  );
}

export function OverviewTab({ profile, requestPrefill, savedPhase = "profile", onNavigate }: CompanyTabProps) {
  const { company, brands, locations, memberships, serviceAreas, sources } = profile;
  const serviceCompany = profileCompany(profile);
  const listedBy = brands.filter(isManufacturerListing);
  const glance: [CompanyTabId, string, string][] = [
    ["brands", "Brands", brands.length ? brands.slice(0, 3).map((b) => b.brand).join(", ") + (brands.length > 3 ? ` +${brands.length - 3}` : "") : "No brands on file"],
    ["coverage", "Where they work", serviceAreas.length ? serviceAreas.map((a) => a.summary).join("; ") : COVERAGE_COPY.unknown],
    [
      "credentials",
      "Credentials",
      [...memberships.map((m) => m.label), ...listedBy.map((b) => b.evidence.label)].join(", ") || NOT_ON_FILE,
    ],
  ];

  return (
    <>
      <p className="text-[15px]/6">
        {company.description ?? <span className="text-muted-foreground">No description on file.</span>}
      </p>
      {serviceCompany && (
        <RequestServiceButton
          labelled
          company={serviceCompany}
          prefill={requestPrefill}
          savedPhase={savedPhase}
          companyId={company.slug}
        />
      )}
      <div className="grid grid-cols-1 gap-2 @lg:grid-cols-3">
        {glance.map(([to, label, value]) => (
          <button
            key={to}
            type="button"
            onClick={() => onNavigate(to)}
            className={cn(WELL, "flex min-w-0 flex-col gap-1 px-3.5 py-3 text-left transition-colors duration-150 hover:bg-accent")}
          >
            <span className="font-mono text-[11px]/4 tracking-wide text-muted-foreground uppercase">{label}</span>
            <span className="line-clamp-2 text-[13.5px]/5">{value}</span>
          </button>
        ))}
      </div>
      <section>
        <SectionHead title="Locations" count={locations.length} />
        {locations.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">No public locations on file.</p>
        ) : (
          <Rows>
            {locations.slice(0, PREVIEW).map((location) => (
              <LocationRow key={location.id} location={location} />
            ))}
          </Rows>
        )}
        {locations.length > PREVIEW && <MoreLink to="coverage" label="All locations" onNavigate={onNavigate} />}
      </section>
      <SourcesLine sources={sources} />
    </>
  );
}

export function CoverageTab({ profile }: CompanyTabProps) {
  const { serviceAreas, locations } = profile;
  return (
    <>
      <section>
        <SectionHead title="Service areas" count={serviceAreas.length} />
        {serviceAreas.length === 0 ? (
          <div className="rounded-2xl bg-[var(--fes-warm,#F3EDE6)] px-3.5 py-3 text-[13px]/5 dark:bg-amber-200/10">
            {COVERAGE_COPY.unknown}. No confirmed service area on file, so call before you count on them.
          </div>
        ) : (
          <Rows>
            {serviceAreas.map((area, i) => (
              <Row
                key={`${area.kind}-${i}`}
                left={<span>{area.summary}</span>}
                right={area.evidence ? <EvidenceMeta evidence={area.evidence} /> : area.kind}
              />
            ))}
          </Rows>
        )}
      </section>
      <section>
        <SectionHead title="Locations" count={locations.length} />
        {locations.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">No public locations on file.</p>
        ) : (
          <Rows>
            {locations.map((location) => (
              <LocationRow key={location.id} location={location} />
            ))}
          </Rows>
        )}
      </section>
    </>
  );
}

export function CredentialsTab({ profile }: CompanyTabProps) {
  const listedBy = profile.brands.filter(isManufacturerListing);
  return (
    <>
      <section>
        <SectionHead title="Memberships" count={profile.memberships.length} />
        {profile.memberships.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">No memberships on file.</p>
        ) : (
          <Rows>
            {profile.memberships.map((membership, i) => (
              <Row
                key={`${membership.label}-${i}`}
                left={
                  <>
                    <EvidenceIcon evidence={membership} />
                    {membership.label}
                  </>
                }
                right={<EvidenceMeta evidence={membership} />}
              />
            ))}
          </Rows>
        )}
      </section>
      <section>
        <SectionHead title="Manufacturer listings" count={listedBy.length} />
        {listedBy.length > 0 && (
          <Rows>
            {listedBy.map((link, i) => (
              <Row
                key={`${link.brand}-${i}`}
                left={
                  <>
                    <EvidenceIcon evidence={link.evidence} />
                    {evidenceText(link.evidence)}
                  </>
                }
                right={<EvidenceMeta evidence={link.evidence} />}
              />
            ))}
          </Rows>
        )}
        <p className="mt-2 max-w-prose text-[12.5px]/5 text-muted-foreground">
          We show “Listed by” when a company appears on a manufacturer’s own service locator. Warranty
          authorization needs a document from the manufacturer.
        </p>
      </section>
      <section>
        <SectionHead title="Licenses and insurance" count={profile.credentials.length} />
        {profile.credentials.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">{NOT_ON_FILE} yet.</p>
        ) : (
          <Rows>
            {profile.credentials.map((credential, i) => (
              <Row
                key={`${credential.name}-${i}`}
                left={credential.name}
                right={credential.evidence ? <EvidenceMeta evidence={credential.evidence} /> : SOURCE_NOT_ON_FILE}
              />
            ))}
          </Rows>
        )}
      </section>
    </>
  );
}

export function CompanyTab({ profile }: CompanyTabProps) {
  const { company, contacts, family, sources } = profile;
  const website = safeHref(company.websiteUrl);
  const facts: [string, string | null][] = [
    ["Type", company.types.join(", ") || null],
    ["Based in", company.place],
    ["Website", company.websiteUrl],
    ["Parent company", family.parent?.name ?? null],
    ["Divisions", family.children.map((child) => child.name).join(", ") || null],
  ];
  const reachable = contacts.flatMap(({ phone, email }) => [
    ...(phone ? [{ Icon: IconPhoneFilled, text: formatPhone(phone), href: telHref(phone) }] : []),
    ...(email && mailtoHref(email) ? [{ Icon: IconMail, text: email, href: mailtoHref(email) }] : []),
  ]);
  const seenOn = uniqueSources(sources);

  return (
    <>
      <section>
        <SectionHead title="At a glance" />
        <Rows>
          {facts.map(([label, value]) => (
            <Row
              key={label}
              left={<span className="text-muted-foreground">{label}</span>}
              right={
                label === "Website" && website ? (
                  <a href={website} target="_blank" rel="noopener noreferrer" className="text-foreground underline-offset-2 hover:underline">
                    {value}
                  </a>
                ) : (
                  <span className={value ? "text-foreground" : undefined}>{value ?? NOT_ON_FILE}</span>
                )
              }
            />
          ))}
        </Rows>
      </section>
      <section>
        <SectionHead title="Contact" count={reachable.length} />
        {reachable.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">No public phone or email on file.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
            {reachable.map(({ Icon, text, href }, i) => {
              const tile = cn(WELL, "flex items-center gap-2.5 px-3.5 py-3");
              const face = (
                <>
                  <Icon size={15} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 text-[14px]/5">{text}</span>
                </>
              );
              return href ? (
                <a key={i} href={href} className={cn(tile, "transition-colors duration-150 hover:bg-accent")}>
                  {face}
                </a>
              ) : (
                <div key={i} className={tile}>
                  {face}
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section>
        <SectionHead title="Sources" count={seenOn.length} />
        {seenOn.length === 0 ? (
          <p className="text-[13px]/5 text-muted-foreground">No sources on file.</p>
        ) : (
          <Rows>
            {seenOn.map(({ name, evidence }) => (
              <Row
                key={name}
                left={name}
                right={<EvidenceMeta evidence={evidence} named={false} />}
              />
            ))}
          </Rows>
        )}
        {sources.length > 0 && (
          <p className="mt-2 text-[12px]/4 text-muted-foreground">
            Last checked {formatSeen(sources.map((s) => s.seenAt ?? "").sort().at(-1) ?? null) ?? "date not on file"}
          </p>
        )}
      </section>
    </>
  );
}
