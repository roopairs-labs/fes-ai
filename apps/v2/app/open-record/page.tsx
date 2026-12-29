import type { Metadata } from "next";
import { RecordReview } from "@/components/app-records/record-review";

export const metadata: Metadata = {
  title: "Open a chat from a record · FES AI",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function OpenRecordPage() {
  return <RecordReview />;
}
