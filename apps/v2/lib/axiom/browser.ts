"use client";

import { Logger, ProxyTransport } from "@axiomhq/logging";
import { nextJsFormatters } from "@axiomhq/nextjs/client";

import { redactingTransport } from "@/lib/telemetry";

export const logger = new Logger({
  transports: [
    redactingTransport(
      new ProxyTransport({
        url: "/api/axiom",
        autoFlush: true,
      }),
    ),
  ],
  formatters: nextJsFormatters,
});
