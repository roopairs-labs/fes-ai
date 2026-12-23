"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { IconAlertTriangleFilled, IconRefresh } from "@tabler/icons-react";

import { cn } from "@/lib/utils";
import { isChunkLoadError, reportClientError } from "./client-errors";

type Variant = "pane" | "inline" | "silent";

type Props = {
  /** What failed, in the user's words: "Settings", "This panel". */
  label: string;
  /** pane fills its region, inline is a compact row, silent renders nothing. */
  variant?: Variant;
  /** A new key (a different thread, section or artifact) clears the failure. */
  resetKey?: string | number | null;
  children: ReactNode;
};

type State = { error: Error | null; resetKey: Props["resetKey"] };

/* One failing region never blanks the app. Convex queries throw into the
   render when they fail (a 1 s timeout on a busy deployment, a dropped
   socket), and a lazy chunk throws when a redeploy pulled it; without a
   boundary either one went all the way up to the page-level "This page
   couldn't load". Try again remounts the region, which re-subscribes its
   queries. A missing chunk only comes back with a reload, so that case
   reloads instead. */
export class SectionErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError(error, { region: this.props.label, componentStack: info.componentStack ?? undefined });
  }

  private retry = () => {
    if (this.state.error && isChunkLoadError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const variant = this.props.variant ?? "pane";
    if (variant === "silent") return null;
    return <SectionErrorFallback label={this.props.label} variant={variant} onRetry={this.retry} />;
  }
}

export function SectionErrorFallback({
  label,
  variant = "pane",
  onRetry,
}: {
  label: string;
  variant?: Exclude<Variant, "silent">;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-center gap-3 text-muted-foreground",
        variant === "pane" ? "h-full min-h-40 flex-col justify-center px-6 py-8" : "rounded-xl px-3 py-2.5",
      )}
    >
      <span className="flex items-center gap-2">
        <IconAlertTriangleFilled size={variant === "pane" ? 18 : 15} className="shrink-0" />
        <span className={cn("font-medium", variant === "pane" ? "text-[15px]/5" : "text-[13px]/5")}>
          {label} couldn&apos;t load.
        </span>
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-primary px-3.5 py-2 text-[13px]/4 font-medium text-primary-foreground transition-[background-color,scale] duration-150 hover:bg-(--primary-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.96]"
      >
        <IconRefresh size={14} />
        Try again
      </button>
    </div>
  );
}
