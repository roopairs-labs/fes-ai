import { createOnRequestError } from "@axiomhq/nextjs";
import type { Instrumentation } from "next";

import { logger } from "@/lib/axiom/server";
import { loggedHeaders } from "@/lib/telemetry";

const logRequestError = createOnRequestError(logger);

export const onRequestError: Instrumentation.onRequestError = (error, request, context) =>
  logRequestError(error, { ...request, headers: loggedHeaders(request.headers) }, context);
