// junit.ts: read the JUnit reports that "bun test" and vitest write, and fall
// back to the console log when a run dies before it writes one.

export type Failure = { file: string; name: string; type: string; message: string };
export type Parsed = {
  tests: number;
  failed: number;
  skipped: number;
  failures: Failure[];
  slowest: { file: string; name: string; time: number }[];
  cases: { file: string; name: string; time: number; status: "pass" | "fail" | "skip" }[];
};

function unescapeXml(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w.:-]+)="([^"]*)"/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
}

export function parseJunit(xml: string, runner: "bun" | "vitest"): Parsed {
  const cases: Parsed["cases"] = [];
  const failures: Failure[] = [];
  const suites: string[] = [];
  let current: { file: string; name: string; time: number; status: "pass" | "fail" | "skip" } | null = null;

  const tagRe = /<(\/?)(testsuites|testsuite|testcase|failure|error|skipped)\b([^>]*?)(\/?)>/g;
  for (const m of xml.matchAll(tagRe)) {
    const [, closing, tag, rawAttrs, selfClosing] = m;
    if (tag === "testsuite") {
      if (closing) suites.pop();
      else if (!selfClosing) suites.push(attrs(rawAttrs).name ?? "");
      continue;
    }
    if (tag === "testcase") {
      if (closing) {
        current = null;
        continue;
      }
      const a = attrs(rawAttrs);
      // bun nests one <testsuite> per describe under a file-level suite;
      // vitest puts the file in classname and the describe path in the name.
      const file = runner === "bun" ? (a.file ?? suites[0] ?? "") : (a.classname ?? suites[0] ?? "");
      const name = runner === "bun" ? [...suites.slice(1), a.name].join(" > ") : a.name;
      current = { file, name, time: Number(a.time ?? 0), status: "pass" };
      cases.push(current);
      if (selfClosing) current = null;
      continue;
    }
    if (closing || !current) continue;
    if (tag === "skipped") current.status = "skip";
    if (tag === "failure" || tag === "error") {
      current.status = "fail";
      const a = attrs(rawAttrs);
      let body = "";
      if (!selfClosing) {
        const end = xml.indexOf("</" + tag + ">", m.index! + m[0].length);
        if (end > 0) body = unescapeXml(xml.slice(m.index! + m[0].length, end));
      }
      failures.push({
        file: current.file,
        name: current.name,
        type: a.type ?? tag,
        message: ((a.message ?? "") + (body ? "\n" + body : "")).slice(0, 4000),
      });
    }
  }

  const slowest = cases
    .filter((c) => c.status !== "skip")
    .sort((x, y) => y.time - x.time)
    .slice(0, 10)
    .map(({ file, name, time }) => ({ file, name, time }));
  return {
    tests: cases.length,
    failed: cases.filter((c) => c.status === "fail").length,
    skipped: cases.filter((c) => c.status === "skip").length,
    failures,
    slowest,
    cases,
  };
}

export function scrapeLog(log: string, timedOut: boolean): Failure[] {
  const hits = log
    .split("\n")
    .filter((l) => /^\(fail\)|^\s*(FAIL|×|✗)\s|error:|Error:|Unhandled|panic|Segmentation|SIGKILL|SIGSEGV|timed out/.test(l))
    .slice(0, 40);
  const tail = log.split("\n").slice(-25).join("\n");
  return [
    {
      file: "<run>",
      name: timedOut ? "<run killed by the driver's time limit>" : "<failed outside a test case>",
      type: "RunFailure",
      message: (hits.join("\n") + "\n--- tail ---\n" + tail).slice(0, 6000),
    },
  ];
}
