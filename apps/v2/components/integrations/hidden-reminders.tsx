import { hiddenRemindersText, type HiddenRevocations } from "@/lib/connector-status";

/** Says how many more disconnects are being followed up than the page lists. */
export function HiddenReminders({ hidden }: { hidden: HiddenRevocations }) {
  return hiddenRemindersText(hidden).map((line) => (
    <p key={line} className="mb-7 px-1 text-[12px] text-muted-foreground">
      {line}
    </p>
  ));
}
