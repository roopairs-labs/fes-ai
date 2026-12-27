import { IconCircleCheckFilled } from "@tabler/icons-react";

import { CONNECT_CAPABILITIES } from "@/lib/connect";
import { FES_STARTERS } from "@/lib/fes-starters";

const card =
  "rounded-3xl bg-white p-5 ring-1 ring-black/7 sm:p-6 dark:bg-[#161615] dark:ring-white/8";

export function DirectoryVisual() {
  return (
    <div className={card}>
      <ul className="flex flex-col gap-3 text-[13px] leading-snug">
        {CONNECT_CAPABILITIES.map((item) => (
          <li key={item} className="flex gap-2.5">
            <IconCircleCheckFilled
              size={16}
              aria-hidden
              className="mt-px shrink-0 text-[#0c82f2]"
            />
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function QuestionsVisual() {
  return (
    <div className={card}>
      <ul
        aria-label="Example questions"
        className="flex flex-col items-end gap-2.5 text-[13px] leading-snug"
      >
        {FES_STARTERS.slice(0, 4).map((question) => (
          <li
            key={question}
            className="max-w-[90%] rounded-2xl rounded-br-md bg-[#0c82f2] px-3.5 py-2 text-white"
          >
            {question}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ArtifactVisual() {
  const bars = [32, 44, 38, 56, 62, 74, 88];
  return (
    <div aria-hidden className={card}>
      <div className="flex items-center justify-between text-xs font-medium">
        <span>walk-in-temperatures</span>
        <span className="rounded-full bg-[#0c82f2]/10 px-2 py-0.5 text-[10px] text-[#0c82f2]">
          editable
        </span>
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <span className="h-2 w-4/5 rounded-full bg-black/6 dark:bg-white/8" />
        <span className="h-2 w-full rounded-full bg-black/6 dark:bg-white/8" />
        <span className="h-2 w-3/5 rounded-full bg-black/6 dark:bg-white/8" />
      </div>
      <div className="mt-5 flex h-24 items-end gap-1.5">
        {bars.map((height, index) => (
          <span
            key={height}
            style={{ height: `${height}%` }}
            className={`flex-1 rounded-t-md ${index === bars.length - 1 ? "bg-[#0c82f2]" : "bg-[#0c82f2]/30"}`}
          />
        ))}
      </div>
    </div>
  );
}
