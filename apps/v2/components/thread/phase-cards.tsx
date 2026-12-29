"use client";

import { memo } from "react";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import type { MessagePhase } from "@/lib/messages";
import { samePhases } from "@/lib/phase-activity";
import type { MessagePhaseKind } from "@/lib/phase-kinds";
import { IntegrationSuggestionCard } from "@/components/integrations/integration-suggestion-card";
import { DocumentCard } from "./artifacts/document-card";
import { ChartCard } from "./chart/chart-card";
import { HtmlCard } from "./artifacts/html-card";
import { GeneratingImageFrame, MorphingImage } from "./generated-image";
import { LeftOutCard } from "./left-out-card";
import { QuestionCard } from "./question-card";
import { ApprovalCard } from "./approval-card";
import { WeatherWidget } from "./weather/weather-widget";
import { FES_RENDERERS } from "./fes/renderers";
import { FES_DATA_RENDERERS } from "./fes-data/renderers";
import type { PhaseRendererRegistry } from "./phase-renderer";

/* The rich phase blocks — weather widgets, charts, document cards, HTML
   artifacts, painted images, FES Directory results — rendered between the
   activity chips and the prose. Chip-sized phase kinds stay in
   phase-chips.tsx; this file owns everything that takes up real estate.
   Each kind's renderer sits in one registry keyed by phase kind; FES cards
   register from components/thread/fes/renderers.tsx. A card that fails says
   so in its own place, and the conversation around it stays. */

/** An image phase earns a card while painting or once pictures landed;
 * failed and legacy paints stay a quiet chip (phase-chips.tsx defers to
 * this so the two never double up). */
export function isImageCardPhase(phase: MessagePhase): boolean {
  return (
    phase.kind === "image" &&
    (phase.pending === true || (phase.images ?? []).length > 0)
  );
}

/** Rich renderers by phase kind. A kind with no entry renders no card. */
const PHASE_RENDERERS: PhaseRendererRegistry = {
  weather: ({ phase, key, animate }) =>
    phase.pending ? null : <WeatherWidget key={key} phase={phase} animate={animate} />,
  /* Still drawing: the activity line above is narrating it
     (lib/phase-activity.ts), so nothing goes here until the spec lands and
     the card can draw the whole chart at once. */
  chart: ({ phase, key, animate, messageId, phaseIndex }) =>
    phase.pending ? null : (
      <ChartCard
        key={key}
        phase={phase}
        animate={animate}
        messageId={messageId}
        phaseIndex={phaseIndex}
      />
    ),
  document: ({ phase, key, messageTerminal }) => (
    <DocumentCard key={key} phase={phase} messageTerminal={messageTerminal} />
  ),
  html: ({ phase, key, order, messageTerminal }) => (
    <HtmlCard key={key} phase={phase} order={order} messageTerminal={messageTerminal} />
  ),
  integrationSuggestion: ({ phase, key, animate }) =>
    phase.pending ? null : (
      <IntegrationSuggestionCard key={key} phase={phase} animate={animate} />
    ),
  question: ({ phase, key }) =>
    phase.pending ? null : <QuestionCard key={key} phase={phase} />,
  // The reply that raised the card may still be finishing; an approval given
  // now is queued on the server and runs once it settles.
  approval: ({ phase, key, messageTerminal }) =>
    phase.pending ? null : (
      <ApprovalCard key={key} phase={phase} generating={!messageTerminal} />
    ),
  image: ({ phase, key }) => {
    if (!isImageCardPhase(phase)) return null;
    const images = phase.images ?? [];
    return (
      <div key={key} className="mb-2 flex min-w-0 flex-wrap gap-1.5">
        {images.length === 0 ? (
          <GeneratingImageFrame label="Making an image" />
        ) : (
          images.map((url, imageIndex) => (
            <MorphingImage
              key={url}
              src={url}
              alt={phase.prompt ?? `Image ${imageIndex + 1}`}
            />
          ))
        )}
      </div>
    );
  },
  leftOut: ({ phase, key }) => <LeftOutCard key={key} name={phase.name ?? "Card"} />,
  ...FES_RENDERERS,
  ...FES_DATA_RENDERERS,
};

/** What a card is called when it can't load. */
const CARD_LABELS: Partial<Record<MessagePhaseKind, string>> = {
  document: "This document",
  html: "This visualization",
};

export const PhaseCards = memo(function PhaseCards({
  phases,
  animate,
  order = 0,
  messageTerminal = false,
  messageId,
  phaseIndex,
}: {
  phases: MessagePhase[];
  /** Entrance animations — only for cards landing mid-stream. */
  animate: boolean;
  /** The message these phases belong to, and where the first one sits in it.
   *  A live chart re-reads its integration through that address. */
  messageId?: string;
  phaseIndex?: number;
  /** Thread position of these phases (message createdAt + phase index),
   *  so visual cards for one artifact can agree on who is furthest along. */
  order?: number;
  /** The message has settled (complete/stopped/error) — nothing more is
   *  coming, so cards must not stay in a working state. */
  messageTerminal?: boolean;
}) {
  const cards = phases
    .map((phase, index) => {
      const card = PHASE_RENDERERS[phase.kind]?.({
        phase,
        key: index,
        animate,
        order: order + index / 1_000_000,
        messageTerminal,
        messageId,
        phaseIndex: phaseIndex === undefined ? undefined : phaseIndex + index,
      });
      return card ? (
        <SectionErrorBoundary
          key={index}
          label={CARD_LABELS[phase.kind] ?? "This card"}
          variant="inline"
          resetKey={phase.documentId ?? phase.htmlId}
        >
          {card}
        </SectionErrorBoundary>
      ) : null;
    })
    .filter(Boolean);

  if (cards.length === 0) return null;
  return <>{cards}</>;
},
/* A reply grows a character and the whole turn re-renders — including every
   chart and artifact card already sitting above the tail. Nothing here
   depends on the prose, so nothing here needs to move. */
(previous, next) =>
  previous.animate === next.animate &&
  previous.order === next.order &&
  previous.messageTerminal === next.messageTerminal &&
  previous.messageId === next.messageId &&
  previous.phaseIndex === next.phaseIndex &&
  samePhases(previous.phases, next.phases));
