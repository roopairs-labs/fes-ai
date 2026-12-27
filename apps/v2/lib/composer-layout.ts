/* Which shape the message bar takes: one row, or the text on its own row above
   the controls. The composer measures, this decides. */

/* Expand shortly before the text reaches the controls; collapse only once
   it's clearly short again. The window between the two is wider than a
   character, so typing at the boundary never oscillates. */
const EXPAND_BUFFER_PX = 16;
const COLLAPSE_BUFFER_PX = 40;

/** Whether the text needs a row of its own. */
export function textNeedsOwnRow({
  room,
  placeholderWidth,
  textWidth,
  hasBreak,
  expanded,
}: {
  /** What the controls leave for the text when it shares their row. */
  room: number;
  placeholderWidth: number;
  /** The draft laid out on one line. */
  textWidth: number;
  hasBreak: boolean;
  /** The current answer. */
  expanded: boolean;
}): boolean {
  if (hasBreak) return true;
  /* Asked whatever the draft says: a row too narrow for the placeholder is
     too narrow to type in, and this way the first letters don't collapse the
     bar only for the next few to expand it again. */
  if (placeholderWidth >= room) return true;
  return textWidth > room - (expanded ? COLLAPSE_BUFFER_PX : EXPAND_BUFFER_PX);
}
