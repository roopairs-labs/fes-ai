"use client";

import { useState } from "react";

import { ModelGlyph } from "@/components/model-glyph";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatUsdFine } from "@/lib/money";
import {
  formatRecordedMessageUnits,
  formatRowDate,
  formatTokens,
  rowFunding,
  rowTokens,
  useUsageModelLookup,
  type TokenBreakdown,
  type UsageRow,
} from "@/lib/usage-data";
import { SettingsCard } from "../settings-rows";

const COLS = "grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem] items-center gap-3";
const BILLED_COLS =
  "grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)_minmax(3rem,auto)] items-center gap-2 sm:grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_5rem_minmax(9rem,1fr)] sm:gap-3";

const COLLAPSED_ROWS = 25;

function TokenTip({ breakdown }: { breakdown: TokenBreakdown }) {
  const lines: [string, number][] = [
    ["Prompt", breakdown.input],
    ["Output", breakdown.output],
  ];
  return (
    <div className="min-w-36 py-0.5">
      {lines.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4">
          <span className="text-muted-foreground">{label}</span>
          <span className="tabular-nums">{formatTokens(value)}</span>
        </div>
      ))}
      <div className="mt-1 flex items-center justify-between gap-4 border-t border-border pt-1 font-medium">
        <span>Total</span>
        <span className="tabular-nums">{formatTokens(breakdown.total)}</span>
      </div>
    </div>
  );
}

export function UsageTable({
  rows,
  billed,
}: {
  rows: UsageRow[] | undefined;
  billed: boolean;
}) {
  const cols = billed ? BILLED_COLS : COLS;
  const lookupModel = useUsageModelLookup();
  const [showAll, setShowAll] = useState(false);

  const visible = rows && !showAll ? rows.slice(0, COLLAPSED_ROWS) : rows;

  return (
    <SettingsCard>
      <div
        className={`${cols} px-4 py-2.5 text-[13px] font-medium text-muted-foreground`}
      >
        <span>Date</span>
        <span>Model</span>
        <span className="text-right">Tokens</span>
        {billed && <span className="col-span-3 text-right sm:col-span-1">Funding</span>}
      </div>

      {rows === undefined ? (
        <ul className="divide-y divide-border">
          {Array.from({ length: 5 }, (_, index) => (
            <li key={index} className={`${cols} px-4 py-3`}>
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-full max-w-32" />
              <Skeleton className="h-3 w-12 justify-self-end" />
              {billed && <Skeleton className="col-span-3 h-3 w-20 justify-self-end sm:col-span-1" />}
            </li>
          ))}
        </ul>
      ) : rows.length === 0 ? (
        <div className="px-4 py-10 text-center text-[13px]/[18px] text-muted-foreground">
          No requests yet. Send a message and it&apos;ll show up here.
        </div>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {visible!.map((row) => {
              const model = lookupModel(row.model);
              const breakdown = rowTokens(row);
              const funding = billed || row.personalUsageSource ? rowFunding(row) : [];
              return (
                <li key={row.id} className={`${cols} px-4 py-2.5`}>
                  <span className="truncate text-[13px] tabular-nums text-muted-foreground">
                    {formatRowDate(row.createdAt)}
                  </span>
                  <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
                    <ModelGlyph
                      model={model}
                      size={15}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">{model.name}</span>
                  </span>
                  {breakdown ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="cursor-default text-right text-[13px] tabular-nums" />
                        }
                      >
                        {formatTokens(breakdown.total)}
                      </TooltipTrigger>
                      <TooltipContent>
                        <TokenTip breakdown={breakdown} />
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <span className="text-right text-[13px] text-muted-foreground">
                      –
                    </span>
                  )}
                  {funding.length > 0 && (
                    <div className={`col-span-3 flex flex-wrap justify-end gap-x-3 gap-y-0.5 text-right text-[13px] text-muted-foreground ${billed ? "sm:col-span-1 sm:flex-col" : ""}`}>
                      {funding.map(({ label, amount, unit }) => (
                        <span key={label}>
                          {label}
                          {amount !== undefined && (
                            <span className="ml-1 font-medium tabular-nums text-foreground">
                              {unit === "messages"
                                ? `${formatRecordedMessageUnits(amount)} ${amount === 1 ? "message" : "messages"}`
                                : formatUsdFine(amount)}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {!showAll && rows.length > COLLAPSED_ROWS && (
            <div className="flex justify-center p-2">
              <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
                Show all {rows.length}
              </Button>
            </div>
          )}
        </>
      )}
    </SettingsCard>
  );
}
