"use client";

import { useId, useState } from "react";
import { checkTerm, MAX_TERM } from "@whirl/backend/convex/storeSearch/term";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Where a person checks or types the words a store search sends. Nothing
 *  leaves until they press Search. */
export function StoreSearchBox({
  initialTerm = "",
  busy,
  error,
  onSearch,
}: {
  initialTerm?: string;
  busy: boolean;
  /** Why the last search didn't work. */
  error: string | null;
  onSearch: (term: string) => void;
}) {
  const [term, setTerm] = useState(initialTerm);
  const [refusal, setRefusal] = useState<string | null>(null);
  const problemId = useId();
  const problem = refusal ?? (busy ? null : error);

  return (
    <form
      role="search"
      aria-label="Store search"
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const check = checkTerm(term);
        setRefusal(check.ok ? null : check.message);
        if (check.ok) onSearch(check.term);
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Input
          aria-label="Product name or model number"
          placeholder="Product name or model number"
          value={term}
          maxLength={MAX_TERM}
          autoComplete="off"
          enterKeyHint="search"
          readOnly={busy}
          className="coarse:text-base"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => {
            setTerm(event.target.value);
            setRefusal(null);
          }}
        />
        <Button type="submit" size="lg" aria-disabled={busy} className="min-w-20 aria-disabled:opacity-60">
          {busy ? "Searching…" : "Search"}
        </Button>
      </div>
      {problem && (
        <p id={problemId} role="alert" className="text-[12.5px]/4 text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}
