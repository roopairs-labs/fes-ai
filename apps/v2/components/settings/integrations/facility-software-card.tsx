"use client";

import { useState } from "react";
import {
  IconBuildingStore,
  IconCheck,
  IconClipboardList,
  IconKey,
  IconPlug,
  IconPlugConnected,
  IconReceipt,
  IconTool,
  type Icon,
} from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import {
  FACILITY_PRESETS,
  installedFor,
  presetState,
  type FacilityPreset,
  type PresetState,
} from "@/lib/facility-software";
import { errorText, openAuthPopup } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { showToast } from "@/lib/toasts";
import {
  SettingsCard,
  SettingsGroupHeader,
  SettingsRow,
} from "../settings-rows";
import { McpServerForm } from "./mcp-server-form";

/* Facility software: one-click presets over the custom MCP server flow.
   Connect adds (or reuses) the user's server row and opens the vendor's
   own sign-in; API-key vendors unfold the regular form, prefilled. Once
   added, the row also shows under "Custom MCP servers" for edit, pause
   and remove. */

const ICONS: Record<FacilityPreset["icon"], Icon> = {
  tool: IconTool,
  clipboard: IconClipboardList,
  building: IconBuildingStore,
  receipt: IconReceipt,
};

function describe(preset: FacilityPreset, state: PresetState): React.ReactNode {
  if (preset.kind === "soon") {
    return (
      <>
        {preset.description}{" "}
        <span className="text-muted-foreground/70">{preset.reason}</span>
      </>
    );
  }
  if (state === "connected") {
    return (
      <>
        {preset.description}{" "}
        <span className="text-emerald-600 dark:text-emerald-400">
          <IconCheck size={11} className="mr-0.5 -mt-px inline" />
          Connected
        </span>
      </>
    );
  }
  if (state === "needs_reauth") {
    return (
      <>
        {preset.description}{" "}
        <span className="text-destructive">Sign-in expired. Reconnect.</span>
      </>
    );
  }
  return (
    <>
      {preset.description}
      {preset.note && (
        <span className="text-muted-foreground/70"> {preset.note}</span>
      )}
    </>
  );
}

export function FacilitySoftwareCard() {
  const { servers, addServer, testConnection, startOAuth } = useMcpServers();
  // The API-key preset whose prefilled form is open, if any.
  const [keysFor, setKeysFor] = useState<string | null>(null);

  const connectOAuth = (preset: FacilityPreset & { kind: "oauth" }) => {
    const existing = installedFor(preset, servers);
    openAuthPopup(async () => {
      const id =
        existing?.id ??
        (await addServer({
          name: preset.name,
          url: preset.url,
          authMode: "oauth",
        }));
      return (await startOAuth({ id })).authorizationUrl;
    }).catch((error: unknown) =>
      showToast(errorText(error, "Couldn't start the sign-in. Try again.")),
    );
  };

  return (
    <section>
      <SettingsGroupHeader
        title="Facility software"
        description="Sign in to the work order system you already use and every chat can look up assets and work orders."
      />
      <SettingsCard>
        {FACILITY_PRESETS.map((preset) => {
          const server = installedFor(preset, servers);
          const state = presetState(preset, server);
          const RowIcon = ICONS[preset.icon];
          let control: React.ReactNode = null;
          if (preset.kind === "soon") {
            control = (
              <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-xs text-muted-foreground dark:bg-white/[0.08]">
                Coming soon
              </span>
            );
          } else if (state === "connected") {
            control = null;
          } else if (preset.kind === "oauth") {
            control = (
              <Button
                size="sm"
                variant={state === "needs_reauth" ? "default" : "secondary"}
                disabled={servers === undefined}
                onClick={() => connectOAuth(preset)}
              >
                {state === "needs_reauth" ? (
                  <IconPlugConnected size={13} stroke={2} />
                ) : (
                  <IconPlug size={13} stroke={2} />
                )}
                {state === "needs_reauth" ? "Reconnect" : "Connect"}
              </Button>
            );
          } else if (!server && keysFor !== preset.id) {
            control = (
              <Button
                size="sm"
                variant="secondary"
                disabled={servers === undefined}
                onClick={() => setKeysFor(preset.id)}
              >
                <IconKey size={13} stroke={2} />
                Add API keys
              </Button>
            );
          } else if (server) {
            // Keys saved but missing or rejected: fix them in the server row.
            control = (
              <span className="text-xs text-muted-foreground">
                Edit below in Custom MCP servers
              </span>
            );
          }
          return (
            <SettingsRow
              key={preset.id}
              icon={RowIcon}
              title={preset.name}
              description={describe(preset, state)}
              control={control}
            >
              {preset.kind === "headers" && keysFor === preset.id && !server && (
                <McpServerForm
                  initial={{
                    name: preset.name,
                    url: preset.url,
                    authMode: "headers",
                    headerKeys: preset.headerKeys,
                  }}
                  onSave={async (args) => {
                    await addServer(args);
                  }}
                  onTest={(args) => testConnection(args)}
                  onCancel={() => setKeysFor(null)}
                />
              )}
            </SettingsRow>
          );
        })}
      </SettingsCard>
    </section>
  );
}
