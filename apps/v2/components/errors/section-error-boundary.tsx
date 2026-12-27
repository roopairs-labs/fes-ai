"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { IconAlertTriangleFilled, IconRefresh } from "@tabler/icons-react";

import { cn } from "@/lib/utils";
import { isAccessError } from "@/lib/team-access";
import { isChunkLoadError, reportClientError } from "./client-errors";

type Variant = "pane" | "inline" | "compact" | "silent";

type Props = {
  /** What failed, in the user's words: "Settings", "This panel". */
  label: string;
  /** pane fills its region, inline is a compact row, compact is a small
   *  "Couldn't load. Retry" chip for a control (a toolbar, a row of chips),
   *  silent renders nothing and is only for regions with nothing to click. */
  variant?: Variant;
  /** Where the compact chip sits, for hosts that are not in the layout flow. */
  fallbackClassName?: string;
  /** A new key (a different thread, section or artifact) clears the failure. */
  resetKey?: string | number | null;
  /** Hears about the failure, for a region that shows it somewhere else. */
  onError?: () => void;
  children?: ReactNode;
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
    // Lost team access: the shell's access gate takes over, not a crash.
    if (isAccessError(error)) return;
    reportClientError(error, { region: this.props.label, componentStack: info.componentStack ?? undefined });
    this.props.onError?.();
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
    if (isAccessError(error)) return null;
    const variant = this.props.variant ?? "pane";
    if (variant === "silent") return null;
    if (variant === "compact") {
      return (
        <SectionErrorChip label={this.props.label} className={this.props.fallbackClassName} onRetry={this.retry} />
      );
    }
    return <SectionErrorFallback label={this.props.label} variant={variant} onRetry={this.retry} />;
  }
}

export function SectionErrorFallback({
  label,
  variant = "pane",
  onRetry,
}: {
  label: string;
  variant?: Exclude<Variant, "silent" | "compact">;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-center gap-3 text-muted-foreground",
        variant === "pane"
          ? "h-full min-h-40 flex-col justify-center px-6 py-8"
          : "flex-wrap gap-y-2 rounded-xl px-3 py-2.5",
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

/** A failed control keeps its spot: a small chip instead of vanishing. */
export function SectionErrorChip({
  label,
  className,
  onRetry,
}: {
  label: string;
  className?: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[12px]/4 text-muted-foreground",
        className,
      )}
    >
      <IconAlertTriangleFilled size={12} className="shrink-0" aria-hidden />
      <span>
        <span className="sr-only">{label}: </span>
        Couldn&apos;t load.
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex cursor-pointer items-center gap-1 rounded-full font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <IconRefresh size={12} aria-hidden />
        Retry
      </button>
    </div>
  );
}
