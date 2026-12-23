import { notFound } from "next/navigation";

import { FesGallery } from "@/components/debug/fes-gallery";

/* /debug/fes — every FES card state from test/fixtures/fes.ts, for
   Playwright and eyeballing. Dev builds only. */
export default function FesGalleryPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <FesGallery />;
}
