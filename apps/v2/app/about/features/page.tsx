import type { Metadata } from "next";
import {
  IconCertificate,
  IconClipboardListFilled,
  IconFileTextFilled,
  IconPackage,
  IconPlugConnected,
  IconSettingsFilled,
} from "@tabler/icons-react";

import { BentoCell, BentoGrid } from "@/components/marketing/bento";
import {
  ArtifactVisual,
  DirectoryVisual,
  QuestionsVisual,
} from "@/components/marketing/feature-visuals";
import {
  Lede,
  PageTitle,
  SplitSection,
} from "@/components/marketing/page-blocks";
import { HOME_SUBLINE } from "@/lib/fes-starters";
import { MODULE_COPY } from "@/lib/module-preferences";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Features · FES AI",
  description:
    "Find Service Companies, troubleshoot equipment, and keep your team's purchases and service requests in one place.",
  path: "/about/features",
});

/* Only what works on the live site today. Web search, memory and billing are
   switched off there (convex/features.ts), so none of them belongs here. */
export default function FeaturesPage() {
  return (
    <article>
      <PageTitle>Features</PageTitle>
      <Lede>{HOME_SUBLINE}</Lede>
      <SplitSection
        title="Find who fixes it"
        body="Ask for a Service Company, a manufacturer, a rep or dealer, a part or a brand, and compare, call or open real listings. When the data doesn't confirm coverage or hours, it says so instead of guessing."
        visual={<DirectoryVisual />}
      />
      <SplitSection
        reverse
        title="Work out what's wrong"
        body="Troubleshoot a piece of restaurant equipment safely, then find a Service Company if it needs one."
        visual={<QuestionsVisual />}
      />
      <BentoGrid columns={3}>
        <BentoCell
          icon={IconCertificate}
          title="Warranty"
          body="Gather the model and serial number, then go to the manufacturer's own warranty process."
        />
        <BentoCell
          icon={IconSettingsFilled}
          title="Parts"
          body="Identify the right part from the data plate, then go to the manufacturer's parts resources."
        />
        <BentoCell
          icon={IconFileTextFilled}
          title="Documents"
          body="Turn an answer into a letter or a checklist you can edit and share."
        />
        <BentoCell
          icon={IconPackage}
          title={MODULE_COPY.orders.label}
          body={MODULE_COPY.orders.description}
        />
        <BentoCell
          icon={IconClipboardListFilled}
          title={MODULE_COPY.requests.label}
          body={MODULE_COPY.requests.description}
        />
        <BentoCell
          icon={IconPlugConnected}
          title="ChatGPT and Claude"
          body="Add the FES Directory to the one you already use and ask who fixes your equipment there."
        />
      </BentoGrid>
      <SplitSection
        title="Replies you can keep"
        body="Answers can land as documents and visualizations. Edit them, extend them, and come back tomorrow."
        visual={<ArtifactVisual />}
      />
    </article>
  );
}
