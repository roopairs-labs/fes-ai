"use client";

import type { SignedOutApp } from "@whirl/backend/convex/connectedApps/heldReply";

import { Button } from "@/components/ui/button";
import { useConnectedItems } from "@/lib/connected-items";
import { isBack, ReconnectCards } from "./reconnect-card";

/* In place of a reply that waits for the person to sign in to an app again.
   Their message is kept, and is answered as soon as they are back. */

const backLine = (name: string) => `${name} is connected again.`;

export function HeldReply({
  apps,
  animate,
  onAnswer,
}: {
  apps: SignedOutApp[];
  animate: boolean;
  /** Starts the reply. Absent for someone who is only reading the chat. */
  onAnswer?: () => void;
}) {
  const connected = useConnectedItems();
  const back = apps.every(({ serverId }) =>
    connected.some((item) => item.connection?.serverId === serverId && isBack(item)),
  );
  return (
    <div className="flex w-full max-w-md min-w-0 flex-col items-start">
      <ReconnectCards
        serverIds={apps.map(({ serverId }) => serverId)}
        animate={animate}
        onBack={onAnswer}
        backLine={backLine}
      />
      <HeldReplyLine apps={apps} back={back} onAnswer={onAnswer} />
    </div>
  );
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

export function HeldReplyLine({
  apps,
  back,
  onAnswer,
}: {
  apps: SignedOutApp[];
  /** Each of them is connected again. */
  back: boolean;
  onAnswer?: () => void;
}) {
  const names = list.format(apps.map(({ name }) => name));
  return (
    <div className="mt-1 mb-1 flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1">
      <p className="min-w-0 text-[13px]/[18px] text-muted-foreground [overflow-wrap:anywhere]">
        {!onAnswer
          ? `This message waits for a new sign-in to ${names}.`
          : back
            ? "Your message is saved and ready to be answered."
            : `Your message is saved. It's answered once you sign in to ${names} again.`}
      </p>
      {onAnswer && (
        <Button size="sm" variant={back ? "default" : "secondary"} onClick={onAnswer}>
          {back ? "Answer now" : `Answer without ${apps.length > 1 ? "them" : "it"}`}
        </Button>
      )}
    </div>
  );
}
