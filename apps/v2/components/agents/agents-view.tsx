"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useConvexAuth } from "convex/react";
import { IconPlus } from "@tabler/icons-react";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { AGENT_LIMITS } from "@whirl/backend/convex/agentKit/spec";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  setNextChatAgent,
  toAgentInput,
  useAgents,
  type Agent,
  type AgentInput,
} from "@/lib/agents";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";
import { WorkspaceModulePage } from "../workspace-module-page";
import { AgentCard } from "./agent-card";
import { AgentForm, EMPTY_AGENT } from "./agent-form";

/* The Agents page: the four starters everyone has, the user's own agents,
   and the form to make or change one. "Start a chat" hands the pick to the
   composer on the chat face and goes home, so the next message runs as it. */

type Editing =
  | { kind: "new"; initial: AgentInput; title: string }
  | { kind: "edit"; agent: Agent };

function AgentGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2">{children}</div>;
}

function Shelf({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-8">
      <div className="mb-3 px-1">
        <h2 className="text-[13.5px] font-semibold tracking-tight">{title}</h2>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

export function AgentsView() {
  return (
    <WorkspaceModulePage module="agents">
      <AgentsPage />
    </WorkspaceModulePage>
  );
}

function AgentsPage() {
  const { isAuthenticated } = useConvexAuth();
  const { openHome, agentsOpen } = useView();
  const { starters, mine, createAgent, updateAgent, removeAgent } = useAgents();
  const { search: searchOn } = useDeploymentFeatures();
  const { userId } = useAuth();
  const [editing, setEditing] = useState<Editing | null>(null);
  /* The form with changes in it, and the one they were asked about losing. */
  const [changed, setChanged] = useState<Editing | null>(null);
  const [discarding, setDiscarding] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);

  /* What each dialog last showed, so it keeps its shape while it fades out.
     Counting the openings gives every form a fresh start. */
  const [shown, setShown] = useState<{ form: Editing; opening: number } | null>(null);
  if (editing && editing !== shown?.form) {
    setShown({ form: editing, opening: (shown?.opening ?? 0) + 1 });
  }
  const form = shown?.form;
  const [asked, setAsked] = useState(deleting);
  if (deleting && deleting !== asked) setAsked(deleting);

  const start = (agent: Agent) => {
    setNextChatAgent(agent.key);
    openHome();
  };

  /* The server refuses one too many; say so before it's written. */
  const startNew = (next: Extract<Editing, { kind: "new" }>) => {
    if (mine && mine.length >= AGENT_LIMITS.perUser) {
      showToast(`You can have up to ${AGENT_LIMITS.perUser} agents. Delete one first.`);
      return;
    }
    setEditing(next);
  };

  const save = async (input: AgentInput) => {
    if (editing?.kind === "edit") {
      await updateAgent({
        id: editing.agent.key as Id<"agents">,
        expectedUpdatedAt: editing.agent.updatedAt,
        ...input,
      });
      showToast("Agent saved.");
    } else {
      await createAgent(input);
      showToast("Agent created.");
    }
  };

  const remove = (agent: Agent) => {
    removeAgent({ id: agent.key as Id<"agents"> })
      .then(() => showToast("Agent deleted."))
      .catch((error: unknown) =>
        showToast(errorText(error, "Couldn't delete that agent. Try again.")),
      );
  };

  /* This page stays mounted behind a chat, so its dialogs have to step aside
     with it. The form waits as it was left; the delete question doesn't. */
  if (!agentsOpen && deleting !== null) setDeleting(null);
  /* A waiting form leaves with whoever wrote it. */
  useEffect(() => () => setEditing(null), [userId]);

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6">
      <div className="mx-auto h-fit w-full max-w-3xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Agents</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Saved helpers with their own goal, sources and permissions. Pick
              one in the message box to use it in a chat.
            </p>
          </div>
          {isAuthenticated && (
            <Button
              onClick={() =>
                startNew({ kind: "new", initial: EMPTY_AGENT, title: "New agent" })
              }
            >
              <IconPlus data-icon="inline-start" />
              New agent
            </Button>
          )}
        </header>

        <Shelf
          title="Starter agents"
          description="Built in and read-only. Copy one to make it your own."
        >
          <AgentGrid>
            {starters
              ? starters.map((agent) => (
                  <AgentCard
                    key={agent.key}
                    agent={agent}
                    searchOn={searchOn}
                    onStart={() => start(agent)}
                    onCopy={
                      isAuthenticated
                        ? () =>
                            startNew({
                              kind: "new",
                              title: `Copy of ${agent.name}`,
                              initial: {
                                ...toAgentInput(agent),
                                name: `${agent.name} (my copy)`.slice(0, 60),
                              },
                            })
                        : undefined
                    }
                  />
                ))
              : Array.from({ length: 4 }, (_, index) => (
                  <Skeleton key={index} className="h-44 rounded-xl" />
                ))}
          </AgentGrid>
        </Shelf>

        {isAuthenticated && (
          <Shelf
            title="Your agents"
            description="Only you can see, run or change these."
          >
            {mine === undefined ? (
              <Skeleton className="h-44 rounded-xl" />
            ) : mine.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">
                No agents yet. Make one from scratch or copy a starter.
              </p>
            ) : (
              <AgentGrid>
                {mine.map((agent) => (
                  <AgentCard
                    key={agent.key}
                    agent={agent}
                    searchOn={searchOn}
                    onStart={() => start(agent)}
                    onEdit={() => setEditing({ kind: "edit", agent })}
                    onDelete={() => setDeleting(agent)}
                  />
                ))}
              </AgentGrid>
            )}
          </Shelf>
        )}
      </div>

      <Dialog
        open={agentsOpen && editing !== null}
        onOpenChange={(open) => {
          if (open) return;
          if (changed === editing) setDiscarding(editing);
          else setEditing(null);
        }}
      >
        <DialogContent
          keepMounted={editing !== null}
          className="top-[6vh] max-h-[88dvh] max-w-lg overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>
              {form?.kind === "edit" ? `Edit ${form.agent.name}` : form?.title}
            </DialogTitle>
            <DialogDescription>
              Agents follow their instructions, use only what you pick here,
              and ask before taking any action when allowed to act.
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="mt-3">
              <AgentForm
                key={shown?.opening}
                initial={form.kind === "edit" ? toAgentInput(form.agent) : form.initial}
                submitLabel={form.kind === "edit" ? "Save" : "Create agent"}
                onChanged={() => setChanged(editing)}
                onSave={save}
                /* A slow save can finish once another form is open. */
                onCancel={() => setEditing((now) => (now === editing ? null : now))}
              />
            </div>
          )}
          {/* Inside the form's dialog, so Escape here answers only the question. */}
          <ConfirmDialog
            open={agentsOpen && discarding !== null && discarding === editing}
            onOpenChange={(open) => {
              if (!open) setDiscarding(null);
            }}
            title="Discard your changes?"
            message="Your changes to this agent haven't been saved."
            confirmLabel="Discard"
            destructive
            onConfirm={() => setEditing(null)}
          />
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete ${asked?.name ?? "this agent"}?`}
        message="Chats that ran as it keep their messages and go back to the regular assistant."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (deleting) remove(deleting);
        }}
      />
    </div>
  );
}
