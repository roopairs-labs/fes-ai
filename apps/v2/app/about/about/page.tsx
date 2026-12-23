import type { Metadata } from "next";

import { CtaLink, Lede, PageTitle } from "@/components/marketing/page-blocks";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "About · FES AI",
  description:
    "FES AI is a chat-first way to find anything in commercial food equipment: Service Companies, manufacturers, reps, dealers, parts and brands.",
  path: "/about/about",
});

const prose =
  "text-[15px] leading-relaxed text-neutral-600 dark:text-neutral-400";

export default function AboutPage() {
  return (
    <article className="max-w-xl">
      <PageTitle>About</PageTitle>
      <Lede>
        FES AI is a chat-first way to find anything in commercial food
        equipment.
      </Lede>
      <div className="mt-8 flex flex-col gap-5">
        <p className={prose}>
          Ask for a Service Company, a manufacturer, a rep or dealer, a part or
          a brand, and it answers with real listings you can compare, call or
          open. When the data doesn&apos;t confirm coverage or hours, it says
          so instead of guessing.
        </p>
        <p className={prose}>
          FES AI is built on{" "}
          <a
            href="https://github.com/whirlchat/whirl"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-fes-green-text hover:underline"
          >
            Whirl
          </a>
          , the open-source chat app by Anterra, under the MIT license.
        </p>
      </div>
      <div className="mt-10">
        <CtaLink href="/" primary>
          Try FES AI
        </CtaLink>
      </div>
    </article>
  );
}
