import { IconCode, IconPlugConnected } from "@tabler/icons-react";

import { displayHost } from "@/lib/site";
import { FES_MCP_URL } from "@/lib/connect";

const card =
  "rounded-3xl bg-white p-5 ring-1 ring-black/7 sm:p-6 dark:bg-[#161615] dark:ring-white/8";

function ServerCard({ name, tools }: { name: string; tools: string[] }) {
  return (
    <div aria-hidden className={card}>
      <div className="flex items-center gap-2 text-xs font-medium">
        <IconPlugConnected size={16} className="text-[#0c82f2]" />
        {name}
      </div>
      <div className="mt-4 rounded-2xl bg-neutral-950 p-4 font-mono text-[12px] text-neutral-300">
        <p className="text-neutral-400">tools/list</p>
        {tools.map((tool) => (
          <div key={tool} className="mt-2 flex items-center gap-2">
            <IconCode size={13} className="text-sky-400" />
            {tool}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ProductServerVisual() {
  return (
    <ServerCard
      name="Your MCP server"
      tools={["list_equipment", "create_work_order", "get_work_order"]}
    />
  );
}

export function DirectoryServerVisual() {
  return (
    <ServerCard
      name={displayHost(FES_MCP_URL)}
      tools={["search_companies", "find_by_brand", "check_coverage", "get_company"]}
    />
  );
}
