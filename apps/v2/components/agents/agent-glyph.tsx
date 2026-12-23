import { IconRobotFace } from "@tabler/icons-react";

/** An agent's face: the same quiet glyph-in-a-well the custom skills use. */
export function AgentGlyph({ size = 40 }: { size?: number }) {
  return (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-xl bg-well text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]"
    >
      <IconRobotFace size={Math.round(size * 0.48)} stroke={1.75} />
    </span>
  );
}
