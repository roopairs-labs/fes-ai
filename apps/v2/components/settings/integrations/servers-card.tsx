"use client";

import { useState } from "react";
import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconPencil,
  IconPlug,
  IconPlugConnected,
  IconPlus,
  IconServer2,
} from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { ToggleSwitch } from "@/components/toggle-switch";
import { errorText, openAuthPopup } from "@/lib/integrations-data";
import { useMcpServers, type McpServer } from "@/lib/mcp-servers";
import { formatRelative } from "@/lib/relative-time";
import { showToast } from "@/lib/toasts";
import { ArmRemoveButton } from "../arm-remove-button";
import {
  SettingsCard,
  SettingsGroupHeader,
  SettingsRow,
} from "../settings-rows";
import { RowSkeletons } from "./installed-row";
import { McpServerForm } from "./mcp-server-form";

/* Bring-your-own MCP servers. Strictly the hand-added kind — store installs
   are integrations and have cards of their own on the Integrations page,
   though both share the same slot pool. Add and edit unfold in place, no
   dialogs. */

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function statusLine(server: McpServer): React.ReactNode {
  const host = (
    <span className="text-muted-foreground/70">{hostOf(server.url)}</span>
  );
  // Same order as the integration rows: expired outranks whatever error text
  // came back with it, because only one of the two says what to do.
  if (server.needsReauth) {
    return (
      <>
        {host} ·{" "}
        <span className="text-destructive">
          <IconAlertTriangleFilled size={11} className="mr-0.5 -mt-px inline" />
          {server.authMode === "oauth"
            ? `${server.needsPermission ? "Needs another permission" : "Sign-in expired"}. Reconnect`
            : (server.lastError ?? "The server refused your key. Enter a new one.")}
        </span>
      </>
    );
  }
  if (server.lastError) {
    return (
      <>
        {host} · <span className="text-destructive">{server.lastError}</span>
      </>
    );
  }
  const waiting =
    server.authMode === "oauth" && !server.oauthConnected
      ? "Not connected yet"
      : server.needsPermission && "Connected, but one tool needs another permission";
  if (waiting) {
    return (
      <>
        {host} ·{" "}
        <span className="text-amber-600 dark:text-amber-400">
          <IconAlertTriangle size={11} className="mr-0.5 -mt-px inline" />
          {waiting}
        </span>
      </>
    );
  }
  if (server.lastConnectedAt) {
    return (
      <>
        {host} ·{" "}
        <span className="text-emerald-600 dark:text-emerald-400">
          <IconCheck size={11} className="mr-0.5 -mt-px inline" />
          Connected {formatRelative(server.lastConnectedAt)}
        </span>
      </>
    );
  }
  return <>{host} · Not tested yet</>;
}

export function ServersCard({
  hide,
}: {
  /** Servers shown somewhere else on the page. */
  hide?: (server: McpServer) => boolean;
}) {
  const {
    servers,
    addServer,
    updateServer,
    setServerEnabled,
    removeServer,
    testConnection,
    startOAuth,
    disconnectOAuth,
  } = useMcpServers();

  // null = no editor; "new" = add form; otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);

  // Store installs are integrations, not servers — they have their own cards.
  const ownServers = servers?.filter((server) => !server.fromStore && !hide?.(server));

  const connect = (server: McpServer) => {
    openAuthPopup(
      async () => (await startOAuth({ id: server.id })).authorizationUrl,
    ).catch((error: unknown) =>
      showToast(errorText(error, "Couldn't start the sign-in. Try again.")),
    );
  };

  return (
    <section>
      <SettingsGroupHeader
        title="Custom MCP servers"
        description="Point FES AI at any remote (HTTP) MCP server. Its tools join every chat."
        control={
          editing === "new" ? undefined : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setEditing("new")}
            >
              <IconPlus size={14} stroke={2} />
              Add server
            </Button>
          )
        }
      />
      <SettingsCard>
        {editing === "new" && (
          <div className="p-4">
            <McpServerForm
              onSave={async (args) => {
                await addServer(args);
              }}
              onTest={(args) => testConnection(args)}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}
        {ownServers === undefined ? (
          <RowSkeletons rows={2} />
        ) : ownServers.length === 0 ? (
          editing !== "new" && (
            <p className="p-4 text-sm text-muted-foreground">
              No servers yet. Add one to give FES AI your own tools.
            </p>
          )
        ) : (
          ownServers.map((server) => {
            const isOAuth = server.authMode === "oauth";
            const needsConnect = isOAuth && !server.oauthConnected;
            const needsReconnect = isOAuth && (server.needsReauth || server.needsPermission);
            const open = editing === server.id;
            return (
              <SettingsRow
                key={server.id}
                icon={IconServer2}
                title={server.name}
                description={statusLine(server)}
                stackOnPhone
                control={
                  open ? undefined : (
                    <div className="flex items-center gap-1">
                      {needsReconnect ? (
                        <Button
                          variant={server.needsReauth ? "default" : "secondary"}
                          size="sm"
                          className="mr-1"
                          onClick={() => connect(server)}
                        >
                          <IconPlugConnected size={13} stroke={2} />
                          Reconnect
                        </Button>
                      ) : (
                        needsConnect && (
                          <Button
                            variant="secondary"
                            size="sm"
                            className="mr-1"
                            onClick={() => connect(server)}
                          >
                            <IconPlug size={13} stroke={2} />
                            Connect
                          </Button>
                        )
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${server.name}`}
                        className="text-muted-foreground"
                        onClick={() => setEditing(server.id)}
                      >
                        <IconPencil size={15} stroke={2} />
                      </Button>
                      <ArmRemoveButton
                        label={server.name}
                        onRemove={() => {
                          removeServer({ id: server.id }).catch(
                            (error: unknown) =>
                              showToast(
                                errorText(
                                  error,
                                  "Couldn't delete that server. Try again.",
                                ),
                              ),
                          );
                        }}
                      />
                      <span className="ml-1">
                        <ToggleSwitch
                          checked={server.enabled}
                          onCheckedChange={(enabled) => {
                            setServerEnabled({
                              id: server.id,
                              enabled,
                            }).catch((error: unknown) =>
                              showToast(
                                errorText(
                                  error,
                                  "That didn't stick. Try again.",
                                ),
                              ),
                            );
                          }}
                          aria-label={`${server.enabled ? "Pause" : "Resume"} ${server.name}`}
                        />
                      </span>
                    </div>
                  )
                }
              >
                {open && (
                  <McpServerForm
                    server={server}
                    onSave={async (args) => {
                      await updateServer({
                        id: server.id,
                        name: args.name,
                        url: args.url,
                        headers: args.headers,
                      });
                    }}
                    onTest={(args) =>
                      testConnection({ id: server.id, ...args })
                    }
                    onConnect={() => connect(server)}
                    onDisconnect={() => {
                      disconnectOAuth({ id: server.id }).catch(
                        (error: unknown) =>
                          showToast(
                            errorText(error, "Couldn't disconnect. Try again."),
                          ),
                      );
                    }}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </SettingsRow>
            );
          })
        )}
      </SettingsCard>
    </section>
  );
}
