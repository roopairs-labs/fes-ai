import { notFound } from "next/navigation";

import { ThreadWorkbench } from "@/components/debug/thread-workbench";

/* /debug: every state a chat can wear, plus a fake streaming reply. Dev
   builds only. */
export default function DebugPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ThreadWorkbench />;
}
