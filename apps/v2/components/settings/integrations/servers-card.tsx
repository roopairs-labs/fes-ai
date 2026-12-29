"use client";

import { useEffect, useRef, useState } from "react";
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
import { inBackground } from "@/lib/background-requests";
import { errorText, openAuthPopup } from "@/lib/integrations-data";
import { useMcpServers, type McpHeaderInput, type McpServer } from "@/lib/mcp-servers";
import { formatRelative } from "@/lib/relative-time";
import { showToast } from "@/lib/toasts";
import { ArmRemoveButton } from "../arm-remove-button";
import {
  SettingsCard,
  SettingsGroupHeader,
  SettingsRow,
} from "../settings-rows";
import { RowSkeletons } from "./installed-row";
import { McpServerForm, type McpServerFilledIn } from "./mcp-server-form";

/* Bring-your-own MCP servers. Strictly the hand-added kind — store installs
   are integrations and have cards of their own on the Integrations page,
   though both share the same slot pool. Add and edit unfold in place, no
   dialogs. */

const REMOVED_NOTICE =
  "This server was removed while you were editing it. Add it again, or cancel.";

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function statusLine(server: McpServer): React.ReactNode {
  const host = hostOf(server.url);
  // Same order as the integration rows: expired outranks whatever error text
  // came back with it, because only one of the two says what to do.
  if (server.needsReauth) {
    return (
      <>
        {host} ·{" "}
        <span className="text-destructive">
          <IconAlertTriangleFilled size={11} className="mr-0.5 -mt-px inline" />
          {server.authMode === "oauth"
            ? "Sign-in expired. Reconnect"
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
  if (server.authMode === "oauth" && !server.oauthConnected) {
    return (
      <>
        {host} ·{" "}
        <span className="text-amber-700 dark:text-amber-400">
          <IconAlertTriangle size={11} className="mr-0.5 -mt-px inline" />
          Not connected yet
        </span>
      </>
    );
  }
  if (server.lastConnectedAt) {
    return (
      <>
        {host} ·{" "}
        <span className="text-emerald-700 dark:text-emerald-400">
          <IconCheck size={11} className="mr-0.5 -mt-px inline" />
          Connected {formatRelative(server.lastConnectedAt)}
        </span>
      </>
    );
  }
  return <>{host} · Not tested yet</>;
}

/** The button that takes the focus next. A new object each time, so the same
 *  one can take it twice. */
type NextFocus = { opener: string } | null;
const ADD = "add";

/** A button that opens a form. The focus is gone once that form closes, or
 *  once a server is removed with its row, and then one of these takes it. */
function OpenerButton({
  opener,
  nextFocus,
  ...props
}: { opener: string; nextFocus: NextFocus } & React.ComponentProps<typeof Button>) {
  const button = useRef<HTMLButtonElement>(null);
  const turn = nextFocus?.opener === opener ? nextFocus : null;
  useEffect(() => {
    // Someone who has already gone on to something else keeps their place.
    if (turn && document.activeElement === document.body) button.current?.focus();
  }, [turn]);
  return <Button ref={button} {...props} />;
}

/** The server whose form is open, as it was then, and its place in the list. */
type Editing = { server: McpServer; index: number };

export function ServersCard({
  hide,
  hideWhenEmpty = false,
}: {
  /** Servers shown somewhere else on the page. */
  hide?: (server: McpServer) => boolean;
  /** Show nothing at all without a server or an open form. */
  hideWhenEmpty?: boolean;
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

  // null = no editor; "new" = add form; otherwise the server being edited.
  const [editing, setEditing] = useState<"new" | Editing | null>(null);
  const edited = editing === "new" ? null : editing;
  const [nextFocus, setNextFocus] = useState<NextFocus>(null);
  const closeForm = (opener: string) => {
    setEditing(null);
    setNextFocus({ opener });
  };

  // Store installs are integrations, not servers — they have their own cards.
  const ownServers = servers?.filter((server) => !server.fromStore && !hide?.(server));
  // A server that's removed elsewhere while its form is open keeps its row
  // until the form closes, so nothing typed there is lost.
  const removed =
    edited !== null &&
    ownServers !== undefined &&
    !ownServers.some(({ id }) => id === edited.server.id);
  const rows = removed
    ? [
        ...ownServers.slice(0, edited.index),
        edited.server,
        ...ownServers.slice(edited.index),
      ]
    : ownServers;

  const connect = (server: McpServer) => {
    openAuthPopup(
      async () => (await startOAuth({ id: server.id })).authorizationUrl,
    ).catch((error: unknown) =>
      showToast(errorText(error, "Couldn't start the sign-in. Try again.")),
    );
  };

  /* A test of something that isn't saved yet is recorded nowhere. Once it's
     saved, the same test again puts "Connected" on its row. */
  const recordTest = (saved: { id: McpServer["id"]; url: string; headers: McpHeaderInput[] }) => {
    inBackground(testConnection(saved)).catch(() => {});
  };
  const add = async ({ tested, ...server }: McpServerFilledIn) => {
    const id = await addServer(server);
    if (tested) recordTest({ id, url: server.url, headers: server.headers });
    closeForm(id);
  };

  if (hideWhenEmpty && !rows?.length && editing === null) return null;
  return (
    <section>
      <SettingsGroupHeader
        title="Custom MCP servers"
        description="Point FES AI at any remote (HTTP) MCP server. Its tools join every chat."
        control={
          editing === "new" || removed ? undefined : (
            <OpenerButton
              opener={ADD}
              nextFocus={nextFocus}
              variant="secondary"
              size="sm"
              onClick={() => setEditing("new")}
            >
              <IconPlus size={14} stroke={2} />
              Add server
            </OpenerButton>
          )
        }
      />
      <SettingsCard>
        {editing === "new" && (
          <div className="p-4">
            <McpServerForm
              onSave={add}
              onTest={(args) => testConnection(args)}
              onCancel={() => closeForm(ADD)}
            />
          </div>
        )}
        {rows === undefined ? (
          <RowSkeletons rows={2} />
        ) : rows.length === 0 ? (
          editing !== "new" && (
            <p className="p-4 text-sm text-muted-foreground">
              No servers yet. Add one to give FES AI your own tools.
            </p>
          )
        ) : (
          rows.map((server, index) => {
            const isOAuth = server.authMode === "oauth";
            const needsConnect = isOAuth && !server.oauthConnected;
            const needsReconnect = isOAuth && server.needsReauth;
            const open = edited?.server.id === server.id;
            const gone = open && removed;
            return (
              <SettingsRow
                key={server.id}
                icon={IconServer2}
                title={server.name}
                description={gone ? "Removed" : statusLine(server)}
                stackOnPhone
                control={
                  open ? undefined : (
                    <div className="flex items-center gap-1">
                      {needsReconnect ? (
                        <Button
                          size="sm"
                          className="mr-1"
                          aria-label={`Reconnect ${server.name}`}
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
                            aria-label={`Connect ${server.name}`}
                            onClick={() => connect(server)}
                          >
                            <IconPlug size={13} stroke={2} />
                            Connect
                          </Button>
                        )
                      )}
                      <OpenerButton
                        opener={server.id}
                        nextFocus={nextFocus}
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${server.name}`}
                        className="text-muted-foreground"
                        onClick={() => setEditing({ server, index })}
                      >
                        <IconPencil size={15} stroke={2} />
                      </OpenerButton>
                      <ArmRemoveButton
                        label={server.name}
                        onRemove={() => {
                          const neighbor = [rows[index + 1], rows[index - 1]].find(
                            (row) => row && row.id !== edited?.server.id,
                          );
                          removeServer({ id: server.id }).then(
                            () => setNextFocus({ opener: neighbor?.id ?? ADD }),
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
                          aria-label={server.name}
                        />
                      </span>
                    </div>
                  )
                }
              >
                {open && (
                  <McpServerForm
                    server={gone ? undefined : server}
                    notice={gone ? REMOVED_NOTICE : undefined}
                    onSave={async (args) => {
                      if (gone) {
                        await add(args);
                        return;
                      }
                      const { name, url, headers } = args;
                      await updateServer({ id: server.id, name, url, headers });
                      if (args.tested) recordTest({ id: server.id, url, headers });
                      closeForm(server.id);
                    }}
                    onTest={(args) =>
                      testConnection(gone ? args : { id: server.id, ...args })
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
                    onCancel={() => closeForm(gone ? ADD : server.id)}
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
