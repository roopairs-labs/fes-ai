"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AnimatePresence } from "motion/react";
import { useMutation } from "convex/react";
import type { Editor } from "@tiptap/react";
import type { TablerIcon } from "@tabler/icons-react";
import {
  IconBrowser,
  IconFileCode,
  IconFileFilled,
  IconLayoutDashboard,
  IconLoader2,
} from "@tabler/icons-react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* The two editors are the heaviest thing this app can render — TipTap,
   ProseMirror and KaTeX between them — and this panel is mounted by the
   chat face on every page load, whether or not a document is ever opened.
   Statically imported they rode along on the home route's first paint.
   Split out, they load the moment a document artifact actually opens; the
   panel's own spinner (already the state a loading document sits in) covers
   the fetch. */
const MarkdownEditor = dynamic(
  () =>
    import("@/components/editor/markdown-editor").then(
      (module) => module.MarkdownEditor,
    ),
  { loading: () => <PanelLoading /> },
);
const CodeDocumentEditor = dynamic(
  () =>
    import("@/components/editor/code-document-editor").then(
      (module) => module.CodeDocumentEditor,
    ),
  { loading: () => <PanelLoading /> },
);
import {
  closeArtifactPanel,
  openMapPanel,
  useArtifactPanel,
} from "@/lib/artifact-panel";
import { formatSize } from "@/lib/attachments";
import { addDocumentSelection } from "@/lib/composer-ingest";
import {
  readsLiveData,
  useIsFixtureArtifacts,
  useLiveDocument,
  useLiveHtmlArtifact,
} from "@/lib/live-artifacts";
import { isFocusOutside, panelCoversChat, usePanelCoversChat, watchPanelRow } from "@/lib/panel-room";
import { documentUrl } from "@/lib/share";
import { showToast } from "@/lib/toasts";
import type { SaveDocument } from "@/lib/document-sync";
import { useDocumentText } from "@/lib/use-document-text";
import { retryFailedReads } from "@/lib/use-optional-query";
import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { Button } from "@/components/ui/button";
import {
  CloseButton,
  CopyLinkButton,
  FullscreenToggle,
  useArtifactShell,
  useMinMd,
} from "./artifact-shell";
import { DocumentDownloadMenu } from "./document-download-menu";
import { DocumentNotice } from "./document-notice";
import { CodeDownloadButton } from "./code-download-button";
import { ArtifactDataSources } from "./artifact-data-sources";
import { ArtifactFrameView } from "./artifact-frame-view";
import { HtmlExportButtons } from "./html-export-buttons";
import { CompanyPanelBody } from "../fes/company-panel";
import { MapPanelBody } from "../fes/map/map-panel";

/* The artifact side panel: whirl-authored documents in a full TipTap
   markdown editor (mirroring the body live while it streams, editable with
   debounced save-back once complete), and full HTML pages in a sandboxed
   iframe with export controls. The resizable/fullscreen shell lives in
   artifact-shell.tsx; which artifact is open lives in lib/artifact-panel. */

export function ArtifactPanel() {
  return (
    <>
      <PanelRow />
      <OpenArtifact />
    </>
  );
}

/** Measures the row the chat and the panel share (lib/panel-room.ts). While
 *  the panel covers the chat, nothing in the chat can be reached. Whatever had
 *  the focus there gets it back when the panel closes. */
function PanelRow() {
  const isOpen = useArtifactPanel().target !== null;
  /* Below that width the phone's overlay looks after itself. */
  const minMd = useMinMd();
  const isChatCovered = usePanelCoversChat() && isOpen && minMd;
  const markRef = useRef<HTMLSpanElement>(null);
  const focusedRef = useRef<Element | null>(null);

  useLayoutEffect(() => {
    const row = markRef.current?.parentElement;
    return row ? watchPanelRow(row) : undefined;
  }, []);

  useLayoutEffect(() => {
    const chat = markRef.current?.previousElementSibling;
    if (!chat || !isChatCovered) return;
    focusedRef.current = document.activeElement;
    chat.toggleAttribute("inert", true);
    return () => {
      chat.toggleAttribute("inert", false);
    };
  }, [isChatCovered]);

  /* Not in the cleanup above: React would move the focus back into the
     closing panel. */
  useLayoutEffect(() => {
    if (isOpen) return;
    const focused = focusedRef.current;
    focusedRef.current = null;
    if (focused instanceof HTMLElement && !isFocusOutside(markRef.current?.parentElement)) {
      focused.focus({ preventScroll: true });
    }
  }, [isOpen]);

  return <span ref={markRef} hidden />;
}

function OpenArtifact() {
  const { target, fullscreen } = useArtifactPanel();
  const minMd = useMinMd();
  const Shell = useArtifactShell();
  /* Fullscreen only applies to the desktop embedded pane; the mobile
     overlay already covers everything. */
  const isFullscreen = minMd && fullscreen;

  return (
    <AnimatePresence initial={false}>
      {target?.kind === "document" ? (
        <Shell
          key={`doc:${target.documentId}`}
          label="Document"
          onClose={closeArtifactPanel}
          fullscreen={isFullscreen}
        >
          <DocumentPanelBody
            documentId={target.documentId}
            fullscreen={isFullscreen}
          />
        </Shell>
      ) : target?.kind === "html" ? (
        <Shell
          key={`html:${target.htmlId}`}
          label="Page"
          onClose={closeArtifactPanel}
          fullscreen={isFullscreen}
        >
          <HtmlPanelBody htmlId={target.htmlId} fullscreen={isFullscreen} />
        </Shell>
      ) : target?.kind === "company" ? (
        <Shell
          key={`company:${target.slug}:${target.profile ? "loaded" : "fetch"}`}
          label="Company profile"
          onClose={closeArtifactPanel}
          fullscreen={isFullscreen}
        >
          <CompanyPanelBody
            slug={target.slug}
            profile={target.profile}
            requestPrefill={target.back?.requestPrefill}
            savedPhase={target.savedPhase}
            fullscreen={isFullscreen}
            onBack={
              target.back
                ? () => target.back && openMapPanel(target.back)
                : undefined
            }
          />
        </Shell>
      ) : target?.kind === "map" ? (
        /* Keyed per search, not per selection: picking a pin must not
           remount the map. */
        <Shell
          key={`map:${target.view.id}`}
          label="Map"
          onClose={closeArtifactPanel}
          fullscreen={isFullscreen}
        >
          <MapPanelBody view={target.view} fullscreen={isFullscreen} />
        </Shell>
      ) : null}
    </AnimatePresence>
  );
}

function PanelIconBadge({ icon }: { icon: TablerIcon }) {
  const Glyph = icon;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-black/[0.04] text-muted-foreground dark:bg-white/[0.06]">
      <Glyph size={16} />
    </span>
  );
}

function PanelNote({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center text-[13px]/5 text-muted-foreground">
      {text}
    </div>
  );
}

/* The cards keep their artifact rows subscribed, so this only shows on
   the cold paths (a deep link, a card that never mounted) — a quiet
   spinner, not a skeleton pretending to know the layout. */
function PanelLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
    </div>
  );
}

const tellUnsaved = () =>
  showToast("Couldn't save your last changes. Open the document again to keep them.");
const BOTH_KEPT = "The same words were changed twice at once, so both versions are in the document.";
const tellBothKept = () => showToast(BOTH_KEPT);

/**
 * The panel contents for a whirl-authored document. Reads a live
 * `documents` row: while whirl is writing it the editor mirrors the body
 * as it fills in and stays read-only; once complete the user can edit it
 * (debounced save-back), and a later whirl revision goes in around what they
 * are typing, with a soft highlight so the change is seen.
 */
function DocumentPanelBody({
  documentId,
  fullscreen,
}: {
  documentId: string;
  fullscreen: boolean;
}) {
  /* On /debug the doc comes from canned fixtures (no auth to save back). */
  const fixtures = useIsFixtureArtifacts();
  const { data: doc, failed: isUnreadable } = useLiveDocument(documentId);
  const updateContent = useMutation(api.documents.updateDocumentContent);
  const save = useCallback(
    (edit: Parameters<SaveDocument>[0]) =>
      updateContent({ documentId: documentId as Id<"documents">, ...edit }),
    [updateContent, documentId],
  );
  const ensureShareId = useMutation(api.documents.ensureDocumentShareId);
  const [editor, setEditor] = useState<Editor | null>(null);

  const couldNotOpen = isUnreadable && doc === undefined;
  const streaming = doc?.status === "streaming";
  const isCode = doc?.format === "code";
  const {
    text: displayValue,
    setText,
    connect,
    edit,
    failed,
    retry,
    retrying,
    bothKept,
    dismissBothKept,
  } = useDocumentText({
    documentId,
    copy: doc === undefined ? undefined : { text: doc?.content ?? "", version: doc?.updatedAt ?? 0 },
    streaming,
    save,
    onUnsaved: tellUnsaved,
    onBothKept: tellBothKept,
  });

  /* New documents get their public share token at creation; rows from
     before tokens existed get one minted on first open, so the copy-link
     button shows up for old documents too. Best-effort. */
  useEffect(() => {
    // null: this document can't have a link (incognito chat), so don't ask.
    if (fixtures || !doc || streaming || doc.shortId !== undefined) return;
    void ensureShareId({
      documentId: documentId as Id<"documents">,
    }).catch(() => {});
  }, [fixtures, doc, streaming, documentId, ensureShareId]);

  const title = doc?.title?.trim() || "Document";
  const fileName = doc?.fileName?.trim() || `${title}.txt`;

  const handleCodeChange = (next: string) => {
    setText(next);
    edit(next);
  };

  const handleAddSelection = (selectedText: string) => {
    addDocumentSelection({ documentId, title, selectedText });
    // It lands in the message box, which nobody can see under the panel.
    if (panelCoversChat()) closeArtifactPanel();
  };

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <PanelIconBadge icon={isCode ? IconFileCode : IconFileFilled} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px]/4 font-medium">{title}</span>
          <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px]/3 text-muted-foreground">
            {streaming ? (
              <>
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-amber-500/80" />
                Writing…
              </>
            ) : (
              <>
                {isCode
                  ? `${fileName}${doc?.language ? ` · ${doc.language}` : ""}`
                  : "Document"}
                {doc && displayValue !== null
                  ? ` · ${formatSize(new Blob([doc.content]).size)}`
                  : ""}
              </>
            )}
          </span>
        </span>
        {doc?.shortId && !fixtures ? (
          <CopyLinkButton
            url={documentUrl(doc.shortId)}
            label="Copy share link"
          />
        ) : null}
        {doc === null || couldNotOpen ? null : isCode && displayValue !== null ? (
          <CodeDownloadButton fileName={fileName} content={displayValue} />
        ) : (
          <DocumentDownloadMenu editor={editor} name={`${title}.md`} />
        )}
        <FullscreenToggle fullscreen={fullscreen} />
        <CloseButton onClose={closeArtifactPanel} label="Close document" />
      </header>
      <div className="relative min-h-0 flex-1">
        {doc === null ? (
          <PanelNote text="This document isn't available anymore." />
        ) : couldNotOpen ? (
          <SectionErrorFallback label="This document" onRetry={retryFailedReads} />
        ) : displayValue === null ? (
          <PanelLoading />
        ) : (
          /* Opacity-only ease-in — no transforms, so the text never takes
             a raster snap as the animation lands. */
          <div className="body-fade-in h-full">
            {isCode ? (
              <CodeDocumentEditor
                value={displayValue}
                onChange={handleCodeChange}
                onShow={setText}
                onConnect={fixtures ? undefined : connect}
                editable={!streaming && !fixtures}
                stickToBottom={streaming}
                onAddSelectionToChat={
                  streaming || fixtures ? undefined : handleAddSelection
                }
              />
            ) : (
              <MarkdownEditor
                value={displayValue}
                onChange={edit}
                onConnect={fixtures ? undefined : connect}
                editable={!streaming && !fixtures}
                onEditorReady={setEditor}
                stickToBottom={streaming}
                onAddSelectionToChat={
                  streaming || fixtures ? undefined : handleAddSelection
                }
              />
            )}
          </div>
        )}
      </div>
      {failed && doc ? (
        <DocumentNotice
          text="Your last changes aren't saved."
          action={retrying ? "Saving…" : "Try again"}
          disabled={retrying}
          onAction={retry}
        />
      ) : isUnreadable && doc ? (
        <DocumentNotice
          text="Changes made somewhere else can't show here right now."
          action="Try again"
          onAction={retryFailedReads}
        />
      ) : null}
      {bothKept && doc ? (
        <DocumentNotice text={BOTH_KEPT} action="Got it" onAction={dismissBothKept} />
      ) : null}
    </>
  );
}

/** The panel contents for a whirl-built full page — HTML or React. */
function HtmlPanelBody({
  htmlId,
  fullscreen,
}: {
  htmlId: string;
  fullscreen: boolean;
}) {
  const { data: live, failed } = useLiveHtmlArtifact(htmlId);
  const [frameError, setFrameError] = useState<string | null>(null);
  const building =
    live?.status === "pending" ||
    live?.status === "generating" ||
    live?.status === "streaming";
  const isReact = live?.runtime === "react";
  const bound = readsLiveData(live);
  const title = live?.title?.trim() || (isReact ? "App" : "Page");

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <PanelIconBadge icon={isReact ? IconLayoutDashboard : IconBrowser} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px]/4 font-medium">{title}</span>
          <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px]/3 text-muted-foreground">
            {building ? (
              <>
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-amber-500/80" />
                {isReact ? "Writing…" : "Building…"}
              </>
            ) : bound ? (
              <ArtifactDataSources bindings={live?.bindings ?? []} />
            ) : isReact ? (
              "Interactive app"
            ) : (
              "HTML page"
            )}
          </span>
        </span>
        {live?.content && live.status === "complete" && (
          <HtmlExportButtons
            title={title}
            html={live.content}
            shortId={live.shortId}
            runtime={live.runtime ?? "html"}
            shareable={!bound}
          />
        )}
        <FullscreenToggle fullscreen={fullscreen} />
        <CloseButton onClose={closeArtifactPanel} label="Close page" />
      </header>
      <div className="min-h-0 flex-1">
        {failed && live === undefined ? (
          <SectionErrorFallback label="This page" onRetry={retryFailedReads} />
        ) : live === undefined ? (
          <PanelLoading />
        ) : live === null ? (
          <PanelNote text="This page isn't available anymore." />
        ) : live.status === "failed" ? (
          <PanelNote
            text={
              live.error?.trim() || "Something went wrong while building it."
            }
          />
        ) : building || !live.content ? (
          <div className="flex h-full items-center justify-center">
            <span className="text-shimmer text-[13.5px]/5 font-medium">
              {isReact ? "Writing the app…" : "Building the page…"}
            </span>
          </div>
        ) : (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1">
              <ArtifactFrameView
                artifact={live}
                htmlId={htmlId}
                title={title}
                fill
                onErrorChange={setFrameError}
              />
            </div>
            {frameError ? (
              <div className="shrink-0 border-t border-border px-4 py-2 text-[12px]/5 text-muted-foreground">
                {frameError}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}
