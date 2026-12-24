"use client";

import { Component, type ReactNode } from "react";
import { IconLockFilled, IconRefresh } from "@tabler/icons-react";

import { reportClientError } from "@/components/errors/client-errors";
import { Button } from "@/components/ui/button";
import { orderErrorText } from "./order-errors";

/* The overview query throws when purchasing isn't open to this account
   (it's invite-only) or when the deployment hiccups. The server's own words
   explain the first case, so they're shown as is instead of a generic
   "something broke". Try again remounts and re-subscribes. */

type State = { error: unknown };

export class OrdersBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? new Error("Unknown error") };
  }

  componentDidCatch(error: Error) {
    reportClientError(error, { region: "Orders" });
  }

  render() {
    if (this.state.error === null) return this.props.children;
    const message = orderErrorText(this.state.error, "Orders couldn't load right now.");
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <IconLockFilled size={18} />
          </span>
          <p className="text-sm text-muted-foreground">{message}</p>
          <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
            <IconRefresh data-icon="inline-start" />
            Try again
          </Button>
        </div>
      </div>
    );
  }
}
