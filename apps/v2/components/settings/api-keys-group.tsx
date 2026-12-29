import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

import { ModelKeyCard } from "./model-key-card";
import { SettingsCard, SettingsGroupHeader } from "./settings-rows";

/* Settings > Models: a person's own API keys, where more providers than
   OpenRouter are switched on. */
export function ApiKeysGroup({
  providers,
  openRouter,
}: {
  providers: ModelKeyProvider[];
  /** OpenRouter's row, which the page leads people to. */
  openRouter: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      <SettingsGroupHeader
        title="Your API keys"
        description="Use a key from your own account with a provider."
      />
      <SettingsCard>
        {providers.map((provider) =>
          provider === "openrouter" ? (
            <div key={provider}>{openRouter}</div>
          ) : (
            <ModelKeyCard key={provider} provider={provider} listed folded />
          ),
        )}
      </SettingsCard>
    </div>
  );
}
