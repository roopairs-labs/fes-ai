"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { IconPlug, IconPlus, IconTrash } from "@tabler/icons-react";

import { Field } from "@/components/orders/form-bits";
import { ChoiceCapsules } from "@/components/settings/choice-capsules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCoarsePointer } from "@/lib/coarse-pointer";
import { errorText } from "@/lib/integrations-data";
import type {
  McpAuthMode,
  McpHeaderInput,
  McpServer,
  TestConnectionResult,
} from "@/lib/mcp-servers";
import { Spinner } from "@/components/ui/spinner";

import { ConnectionResult } from "./connection-result";
import { FormBanner } from "./form-banner";

type HeaderRow = { key: string; value: string; isNew?: boolean };

/** What an empty box still needs, in the words our backend has for it. */
const MISSING = {
  name: "Give the server a name.",
  url: "Enter a full https:// URL for the server.",
};
type Box = keyof typeof MISSING;

const failure = (error: unknown, fallback: string): TestConnectionResult => ({
  ok: false,
  toolCount: 0,
  tools: [],
  error: errorText(error, fallback),
});

/** For the form itself on a phone: in one of its boxes, the focus would bring
 *  up the keyboard over the rest. */
const takeFocus = (form: HTMLElement | null) =>
  form?.focus({ preventScroll: true });

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-xs font-medium text-muted-foreground">
      {children}
    </span>
  );
}

/** Prefill for add mode, e.g. a facility software preset. Header values
 *  are never prefilled: the user pastes their own keys. */
export type McpServerFormInitial = {
  name: string;
  url: string;
  authMode: McpAuthMode;
  headerKeys?: string[];
};

export type McpServerFilledIn = {
  name: string;
  url: string;
  authMode: McpAuthMode;
  headers: McpHeaderInput[];
  /** Whether a test of exactly this just went well. */
  tested: boolean;
};

/** Add or edit one MCP server. `server` undefined => add mode. */
export function McpServerForm({
  server,
  initial,
  notice,
  onSave,
  onTest,
  onConnect,
  onDisconnect,
  onCancel,
}: {
  server?: McpServer;
  initial?: McpServerFormInitial;
  /** Something the person should know before they go on. */
  notice?: string;
  /** Saves it and closes the form, or throws why it couldn't. */
  onSave: (filledIn: McpServerFilledIn) => Promise<void>;
  onTest: (args: {
    url: string;
    headers: McpHeaderInput[];
  }) => Promise<TestConnectionResult>;
  onConnect?: () => Promise<void> | void;
  onDisconnect?: () => Promise<void> | void;
  onCancel: () => void;
}) {
  const isEdit = Boolean(server);
  const [authMode, setAuthMode] = useState<McpAuthMode>(
    server?.authMode ?? initial?.authMode ?? "headers",
  );
  const [name, setName] = useState(server?.name ?? initial?.name ?? "");
  const [url, setUrl] = useState(server?.url ?? initial?.url ?? "");
  const [headers, setHeaders] = useState<HeaderRow[]>(
    (server?.headers.map((h) => h.key) ?? initial?.headerKeys ?? []).map(
      (key) => ({ key, value: "" }),
    ),
  );
  const filledIn = JSON.stringify([
    name,
    url,
    authMode,
    headers.filter((header) => header.key || header.value),
  ]);
  const [untouched] = useState(filledIn);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  // What was still missing when Test connection or Save was pressed.
  const [missing, setMissing] = useState<Partial<typeof MISSING>>({});
  // How the last test went, or why the last save didn't.
  const [result, setResult] = useState<TestConnectionResult | null>(null);
  // Goes up with every edit, test and save, so the answer to a test only shows
  // while it's still about what's in the form.
  const turn = useRef(0);
  const clearResult = () => {
    turn.current += 1;
    setResult(null);
  };

  const coarsePointer = useCoarsePointer();
  const nameBox = useRef<HTMLInputElement>(null);
  const urlBox = useRef<HTMLInputElement>(null);
  const addHeaderButton = useRef<HTMLButtonElement>(null);

  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  const isOAuth = authMode === "oauth";
  const connected = server?.oauthConnected === true;
  // Saved header values and sign-ins only go to the address they were saved
  // for, so the server asks for them again at a new one.
  const addressChanged = server !== undefined && trimmedUrl !== server.url;
  const isSaved = (header: HeaderRow) =>
    server?.headers.some((h) => h.hasValue && h.key === header.key.trim()) ??
    false;
  const retypeValues =
    addressChanged && headers.some((header) => isSaved(header) && !header.value);

  const buildHeaderInputs = (): McpHeaderInput[] =>
    isOAuth
      ? []
      : headers
          .map((h) => ({ key: h.key.trim(), value: h.value || undefined }))
          .filter((h) => h.key || h.value);

  const setHeader = (idx: number, patch: Partial<HeaderRow>) => {
    setHeaders((rows) =>
      rows.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
    );
    clearResult();
  };

  const addHeader = () =>
    setHeaders((rows) => [...rows, { key: "", value: "", isNew: true }]);

  const removeHeader = (idx: number) => {
    flushSync(() => setHeaders((rows) => rows.filter((_, i) => i !== idx)));
    clearResult();
    // The button that was pressed can be gone with its header.
    addHeaderButton.current?.focus();
  };

  /** Whether these boxes are filled in. If not, each one says what it needs,
   *  and the first gets the focus. */
  const hasWhatItNeeds = (...needed: Box[]) => {
    const values = { name: trimmedName, url: trimmedUrl };
    const empty = needed.filter((box) => !values[box]);
    setMissing(Object.fromEntries(empty.map((box) => [box, MISSING[box]])));
    const first = empty[0] === "name" ? nameBox : urlBox;
    if (empty.length > 0) first.current?.focus();
    return empty.length === 0;
  };

  const handleTest = async () => {
    if (testing || !hasWhatItNeeds("url")) return;
    setTesting(true);
    clearResult();
    const started = turn.current;
    try {
      const tested = await onTest({
        url: trimmedUrl,
        headers: buildHeaderInputs(),
      });
      if (turn.current === started) setResult(tested);
    } catch (error) {
      if (turn.current === started) {
        setResult(failure(error, "Couldn't run the test. Try again."));
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (saving || !hasWhatItNeeds("name", "url")) return;
    const tested = result?.ok === true;
    setSaving(true);
    clearResult();
    try {
      await onSave({
        name: trimmedName,
        url: trimmedUrl,
        authMode,
        headers: buildHeaderInputs(),
        tested,
      });
    } catch (error) {
      setResult(failure(error, "Couldn't save that server. Try again."));
      setSaving(false);
    }
  };

  return (
    <div
      ref={coarsePointer ? takeFocus : undefined}
      role="group"
      aria-label={server ? `Edit ${server.name}` : "Add server"}
      tabIndex={-1}
      data-unsaved={filledIn !== untouched || undefined}
      className="flex flex-col gap-3 outline-none"
    >
      {notice && (
        <FormBanner tone="warning" role="alert">
          {notice}
        </FormBanner>
      )}

      <Field label="Name" error={missing.name}>
        <Input
          ref={nameBox}
          autoFocus={!coarsePointer}
          aria-invalid={missing.name ? true : undefined}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setMissing((current) => ({ ...current, name: undefined }));
            // A name can be why a save was refused. It never changes a test.
            if (result?.ok === false) clearResult();
          }}
          placeholder="Linear"
          maxLength={60}
        />
      </Field>

      <Field label="Server URL" error={missing.url}>
        <Input
          ref={urlBox}
          aria-invalid={missing.url ? true : undefined}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setMissing((current) => ({ ...current, url: undefined }));
            clearResult();
          }}
          placeholder="https://mcp.example.com/mcp"
          spellCheck={false}
          autoCapitalize="none"
        />
        <span className="text-[11.5px] text-muted-foreground">
          Remote (HTTP) MCP servers only. Local stdio servers aren&apos;t supported.
        </span>
      </Field>

      <div className="flex flex-col gap-1.5">
        <FieldLabel>Authentication</FieldLabel>
        {isEdit ? (
          <span className="text-[12.5px] text-muted-foreground">
            {isOAuth ? "OAuth (sign-in)" : "Custom headers"}
          </span>
        ) : (
          <div className="max-w-56">
            <ChoiceCapsules
              value={authMode}
              onChange={(mode) => {
                setAuthMode(mode);
                clearResult();
              }}
              options={[
                { value: "headers", label: "Headers" },
                { value: "oauth", label: "OAuth" },
              ]}
              aria-label="Authentication mode"
            />
          </div>
        )}
      </div>

      {isOAuth ? (
        <p className="rounded-lg bg-black/[0.025] px-3 py-2 text-xs leading-relaxed text-muted-foreground dark:bg-white/[0.04]">
          {!isEdit
            ? "Save the server, then click Connect to sign in through your browser. FES AI registers itself automatically, no tokens to copy."
            : addressChanged
              ? "A sign-in only works at the address it was made for. Save the new address, then connect again."
              : "FES AI registers itself with the server and you approve access in a popup. No tokens to copy."}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <FieldLabel>Headers</FieldLabel>
            {headers.length < 10 && (
              <Button
                ref={addHeaderButton}
                variant="ghost"
                size="xs"
                onClick={addHeader}
              >
                <IconPlus size={13} stroke={2} />
                Add header
              </Button>
            )}
          </div>
          {headers.length === 0 ? (
            <p className="text-[11.5px] text-muted-foreground">
              Optional. Add an Authorization header to authenticate (e.g.
              <span className="font-medium"> Authorization: Bearer …</span>).
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {headers.map((header, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={header.key}
                    onChange={(event) =>
                      setHeader(idx, { key: event.target.value })
                    }
                    autoFocus={header.isNew}
                    aria-label={`Header ${idx + 1} name`}
                    placeholder="Authorization"
                    spellCheck={false}
                    autoCapitalize="none"
                    className="flex-1"
                  />
                  <Input
                    type="password"
                    aria-label={`Header ${idx + 1} value`}
                    value={header.value}
                    onChange={(event) =>
                      setHeader(idx, { value: event.target.value })
                    }
                    placeholder={
                      !isSaved(header)
                        ? "Bearer …"
                        : addressChanged
                          ? "Enter it again"
                          : "•••••• (unchanged)"
                    }
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    className="flex-1"
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove header ${idx + 1}`}
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => removeHeader(idx)}
                  >
                    <IconTrash size={15} stroke={2} />
                  </Button>
                </div>
              ))}
              {retypeValues && (
                <p className="text-[11.5px] text-muted-foreground">
                  Saved values only go to the address they were saved for. Enter
                  them again for the new one.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {result && <ConnectionResult result={result} />}

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {isOAuth && isEdit && !connected && onConnect && (
            <Button
              variant="secondary"
              size="sm"
              disabled={addressChanged}
              onClick={() => void onConnect()}
            >
              <IconPlug size={14} stroke={2} />
              Connect
            </Button>
          )}
          {(!isOAuth || (isEdit && connected)) && (
            <Button
              variant="secondary"
              size="sm"
              disabled={testing || (isOAuth && addressChanged)}
              className="min-w-[128px]"
              onClick={() => void handleTest()}
            >
              {testing ? (
                <Spinner />
              ) : (
                <>
                  <IconPlug size={14} stroke={2} />
                  Test connection
                </>
              )}
            </Button>
          )}
          {isOAuth && isEdit && connected && onDisconnect && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void onDisconnect()}
            >
              Disconnect
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={saving}
            className="min-w-[84px]"
            onClick={() => void handleSave()}
          >
            {saving ? <Spinner /> : server ? "Save" : "Add server"}
          </Button>
        </div>
      </div>
    </div>
  );
}
