import type { Metadata } from "next";

import { HeroArt } from "@/components/marketing/hero-art";
import { HeroComposer } from "@/components/marketing/hero-composer";
import { Lede, PageTitle } from "@/components/marketing/page-blocks";
import { HOME_HEADLINE } from "@/lib/fes-starters";
import { DEFAULT_TITLE, publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: DEFAULT_TITLE,
  path: "/about",
});

export default function AboutHome() {
  return (
    <article>
      <PageTitle quiet>{HOME_HEADLINE}</PageTitle>
      <Lede>
        Ask for a Service Company, a manufacturer, a rep or dealer, a part or a
        brand, and it answers with real listings you can compare, call or open.
      </Lede>
      <HeroArt />
      <div className="mx-auto mt-16 max-w-2xl">
        <HeroComposer />
      </div>
    </article>
  );
}
