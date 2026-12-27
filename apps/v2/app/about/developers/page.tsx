import type { Metadata } from "next";

import {
  DirectoryServerVisual,
  ProductServerVisual,
} from "@/components/marketing/developer-visuals";
import {
  CtaLink,
  Lede,
  PageTitle,
  SplitSection,
} from "@/components/marketing/page-blocks";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Developers · FES AI",
  description:
    "Connect your product to FES AI over MCP, or use the FES Directory in your own assistant.",
  path: "/about/developers",
});

export default function DevelopersPage() {
  return (
    <article>
      <PageTitle>Developers</PageTitle>
      <Lede>
        FES AI speaks MCP, the open standard for connecting apps to AI. If your
        product speaks it too, the two can work together.
      </Lede>
      <div className="mt-8 flex flex-wrap gap-3">
        <CtaLink href="/connect" primary>
          Use the FES Directory
        </CtaLink>
        <CtaLink href="/about/features">See what FES AI does</CtaLink>
      </div>
      <SplitSection
        title="Your product in FES AI"
        body="Run a remote MCP server and a customer can add it to FES AI by its address. Its tools then work in their chats."
        visual={<ProductServerVisual />}
      />
      <SplitSection
        reverse
        title="The FES Directory in your assistant"
        body="The FES Directory has a public, read-only MCP server. Any assistant that speaks MCP can use it to find Service Companies, manufacturers, reps, dealers and parts suppliers. It needs no account."
        visual={<DirectoryServerVisual />}
      />
    </article>
  );
}
