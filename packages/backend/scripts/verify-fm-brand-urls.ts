// Live check for the parts playbook's brand table: every URL must return
// HTTP 200 and end (after redirects) on the brand's own domain.
// Run: bun scripts/verify-fm-brand-urls.ts   (exits 1 on any failure)
import { BRAND_RESOURCES } from "../convex/builtinSkills/brandResources";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36";

let failures = 0;
let checked = 0;
for (const row of BRAND_RESOURCES) {
  for (const [field, url] of Object.entries({
    parts: row.parts,
    manuals: row.manuals,
    serviceLocator: row.serviceLocator,
    warranty: row.warranty,
  })) {
    if (url === null) continue;
    checked += 1;
    let status = 0;
    let finalUrl = url;
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: { "user-agent": UA },
        signal: AbortSignal.timeout(20_000),
      });
      status = res.status;
      finalUrl = res.url;
      await res.body?.cancel();
    } catch (error) {
      finalUrl = String(error);
    }
    const host = (() => {
      try {
        return new URL(finalUrl).hostname;
      } catch {
        return "";
      }
    })();
    const onDomain = host === row.domain || host.endsWith(`.${row.domain}`);
    const ok = status === 200 && onDomain;
    if (!ok) failures += 1;
    console.log(
      `${ok ? "OK  " : "FAIL"} ${status} ${row.brand} ${field} ${url}${finalUrl !== url ? ` -> ${finalUrl}` : ""}`,
    );
  }
}
console.log(`${checked - failures}/${checked} URLs verified`);
process.exit(failures > 0 ? 1 : 0);
