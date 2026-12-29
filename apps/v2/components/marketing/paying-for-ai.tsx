import type { ReactNode } from "react";
import Link from "next/link";
import { planNotice } from "@whirl/backend/convex/aiPlans/notice";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

import { Lede, PageTitle } from "@/components/marketing/page-blocks";
import {
  BEFORE_YOU_CONNECT,
  CREDITS,
  HOW_TO_DISCONNECT,
  OUR_MODELS,
  ownKey,
  ownPlan,
  PAYING_FOR_AI_LEDE,
  PAYING_FOR_AI_TITLE,
  WHAT_WE_STORE,
} from "@/lib/paying-for-ai";

const prose = "text-[15px] leading-relaxed text-neutral-600 dark:text-neutral-400";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <h2 className="text-[20px] font-semibold leading-tight tracking-tight">{title}</h2>
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </section>
  );
}

function Paragraphs({ of }: { of: string[] }) {
  return of.map((paragraph) => (
    <p key={paragraph} className={prose}>
      {paragraph}
    </p>
  ));
}

function PageLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="w-fit text-[15px] font-medium text-fes-green-text hover:underline">
      {children}
    </Link>
  );
}

export function PayingForAi({
  providers,
  keyProviders,
  paidPlans,
}: {
  /** The providers that are on for everyone, never none. */
  providers: AiPlanProvider[];
  /** Whose API keys can be saved. */
  keyProviders: ModelKeyProvider[];
  /** Billing is on, so there are credits to buy. */
  paidPlans: boolean;
}) {
  const plan = ownPlan(providers);
  const key = ownKey(keyProviders);
  return (
    <article className="max-w-xl">
      <PageTitle>{PAYING_FOR_AI_TITLE}</PageTitle>
      <Lede>{PAYING_FOR_AI_LEDE}</Lede>

      <Section title={OUR_MODELS.title}>
        <Paragraphs of={OUR_MODELS.paragraphs} />
        <PageLink href="/about/pricing">{OUR_MODELS.link}</PageLink>
      </Section>
      <Section title={plan.title}>
        <Paragraphs of={plan.paragraphs} />
      </Section>
      <Section title={key.title}>
        <Paragraphs of={key.paragraphs} />
      </Section>
      {paidPlans && (
        <Section title={CREDITS.title}>
          <Paragraphs of={CREDITS.paragraphs} />
          <PageLink href="/pricing">{CREDITS.link}</PageLink>
        </Section>
      )}
      <Section title={WHAT_WE_STORE.title}>
        <Paragraphs of={WHAT_WE_STORE.paragraphs} />
      </Section>
      <Section title={BEFORE_YOU_CONNECT}>
        {providers.map((provider) => (
          <div key={provider} className="flex flex-col gap-3">
            <h3 className="text-[15px] font-semibold">{planName(provider)}</h3>
            <Paragraphs of={planNotice(provider).paragraphs} />
          </div>
        ))}
      </Section>
      <Section title={HOW_TO_DISCONNECT.title}>
        <Paragraphs of={HOW_TO_DISCONNECT.paragraphs} />
      </Section>
    </article>
  );
}
