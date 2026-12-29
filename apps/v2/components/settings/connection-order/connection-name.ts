import type { Connection } from "@whirl/backend/convex/aiPlans/order";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

/** "ChatGPT plan", "OpenAI key". */
export const connectionName = ({ provider, kind }: Connection) =>
  kind === "plan"
    ? `${planName(provider as AiPlanProvider)} plan`
    : `${KEY_PROVIDERS[provider as ModelKeyProvider].name} key`;
