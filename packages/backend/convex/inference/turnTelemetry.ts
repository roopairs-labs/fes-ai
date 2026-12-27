import { generateText } from "ai";

import {
  INERT_SPAN,
  openBraintrustSpan,
  tracedGenerateText,
  tracedGeneration,
  tracedStreamText,
  untracedStreamText,
  updateBraintrustSpan,
} from "../braintrust";
import { captureAiGeneration, captureServerEvent } from "../posthog";

// What a chat turn tells the vendors that watch us: Braintrust, which keeps the
// conversation, and PostHog, which keeps the numbers.
//
// An incognito chat is deleted for good when the person leaves it, and a copy
// with a vendor would outlive it. So an incognito turn is never traced, and
// PostHog gets its tokens, cost and timings: no words, and no event saying which
// tool, integration or place came up.
//
// Anything working on a turn takes its senders from here instead of importing
// them, so a new event follows the same rule without having to remember it.

const ORDINARY = {
  captureAiGeneration,
  captureServerEvent,
  generateText: tracedGenerateText,
  openBraintrustSpan,
  streamText: tracedStreamText,
  tracedGeneration,
  updateBraintrustSpan,
};

const INCOGNITO: typeof ORDINARY = {
  captureAiGeneration: (generation) =>
    captureAiGeneration({
      ...generation,
      input: undefined,
      outputChoices: undefined,
    }),
  captureServerEvent: async () => {},
  generateText,
  openBraintrustSpan: () => INERT_SPAN,
  streamText: untracedStreamText,
  tracedGeneration: (_context, generate) => generate(),
  updateBraintrustSpan: async () => {},
};

export function turnTelemetry(incognito: boolean) {
  return incognito ? INCOGNITO : ORDINARY;
}
