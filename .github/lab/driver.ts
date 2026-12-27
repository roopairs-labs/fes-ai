#!/usr/bin/env bun
// driver.ts: run a CI test step N times, keep every run's full log and JUnit
// report, and append one JSON record per run (pass or fail, duration, failed
// test names, machine load) to results/<round>.jsonl.
//
//   bun driver.ts --round r1 --variant ci --steps a,b,c,d,e --runs 20
//   bun driver.ts --round r2 --variant randomize --steps a,b,e --runs 20 --seeded --seed-base 1000
//   bun driver.ts --round r3 --variant hog-fair --steps a,b,c,d,e --runs 10 --hog 4 --hog-nice 10
//   bun driver.ts --round r3 --variant tz-kiritimati --steps a,b,c,d,e --runs 3 --env TZ=Pacific/Kiritimati
//   bun driver.ts --round fix --variant my-fix --custom "name|cwd|bun|bun test foo.test.ts" --runs 30
//
// Steps run interleaved (a,b,c,d,e then again) so a burst of outside load is
// spread over every step instead of landing on one.

import { mkdirSync, appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseJunit, scrapeLog, type Failure } from "./junit";

const HOME = process.env.HOME!;
const OUT = process.env.FLAKY_OUT ?? join(HOME, ".capy/work/ci/flaky");
const WT = process.env.FLAKY_WT ?? join(HOME, ".capy/work/ci/flaky-wt");
const BUN_BIN = join(HOME, ".capy/work/ci/bun-1.4.5/bin");

type Runner = "bun" | "vitest";
type Step = { id: string; cwd: string; runner: Runner; cmd: string; env?: Record<string, string> };

const STEPS: Record<string, Step> = {
  a: { id: "a", cwd: "apps/v2", runner: "bun", cmd: "bun test" },
  b: { id: "b", cwd: "packages/backend", runner: "bun", cmd: "bun test tests convex/lockedPolicy.test.ts" },
  c: { id: "c", cwd: "packages/backend", runner: "vitest", cmd: "bunx vitest run" },
  d: {
    id: "d",
    cwd: "packages/backend",
    runner: "vitest",
    cmd: "bunx vitest run convex/membership convex/procurement convex/serviceRequests",
    env: { FES_ACCESS_MODE: "invite_only" },
  },
  e: { id: "e", cwd: "packages/connectors", runner: "bun", cmd: "bun test" },
};

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
function flag(name: string): boolean {
  return process.argv.includes("--" + name);
}
function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === "--" + name) out.push(process.argv[i + 1]);
  });
  return out;
}

const round = arg("round")!;
const variant = arg("variant", "ci")!;
const runs = Number(arg("runs", "1"));
const seeded = flag("seeded");
const seedBase = Number(arg("seed-base", "1000"));
const seedList = arg("seeds")?.split(",").map(Number);
const extraBun = arg("extra-bun", "")!;
const extraVitest = arg("extra-vitest", "")!;
const hogCount = Number(arg("hog", "0"));
const hogNice = Number(arg("hog-nice", "10"));
const testNice = Number(arg("nice", "10"));
const runTimeoutS = Number(arg("run-timeout", "1200"));
const extraEnv: Record<string, string> = {};
for (const kv of args("env")) {
  const eq = kv.indexOf("=");
  extraEnv[kv.slice(0, eq)] = kv.slice(eq + 1);
}

// --custom "id|cwd|runner|command" adds an ad-hoc step (used to reproduce one
// file or one test, and to verify a fix).
const steps: Step[] = [];
for (const spec of args("custom")) {
  const [id, cwd, runner, ...rest] = spec.split("|");
  const custom: Step = { id, cwd, runner: runner as Runner, cmd: rest.join("|") };
  steps.push(custom);
}
for (const id of (arg("steps", "") ?? "").split(",").filter(Boolean)) {
  if (!STEPS[id]) throw new Error("unknown step " + id);
  steps.push(STEPS[id]);
}
if (!round || steps.length === 0) {
  console.error("usage: bun driver.ts --round <name> --steps a,b,c,d,e --runs N [options]");
  process.exit(2);
}

const NCPU = Number(Bun.spawnSync(["nproc"]).stdout.toString().trim());
const CLK_TCK = Number(Bun.spawnSync(["getconf", "CLK_TCK"]).stdout.toString().trim()) || 100;

function loadavg(): string {
  return readFileSync("/proc/loadavg", "utf8").trim().split(" ").slice(0, 3).join(" ");
}
function uptime(): string {
  return Bun.spawnSync(["uptime"]).stdout.toString().trim();
}
// Busy jiffies across every CPU, from the first line of /proc/stat.
function busySeconds(): number {
  const f = readFileSync("/proc/stat", "utf8").split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = f[3] + f[4];
  const total = f.slice(0, 8).reduce((s, n) => s + n, 0);
  return (total - idle) / CLK_TCK;
}

const hogs: Bun.Subprocess[] = [];
function startHogs() {
  // "timeout" is a backstop: the hogs die on their own even if this driver is killed hard.
  const backstop = String(runTimeoutS * runs * steps.length + 600);
  for (let i = 0; i < hogCount; i++) {
    hogs.push(
      Bun.spawn(["nice", "-n", String(hogNice), "timeout", backstop, "yes"], {
        stdout: Bun.file("/dev/null"),
        stderr: "ignore",
      }),
    );
  }
}
function stopHogs() {
  for (const h of hogs.splice(0)) {
    try {
      h.kill("SIGKILL");
    } catch {}
  }
  // "timeout" forks "yes" as a child: make sure none of ours is left behind.
  Bun.spawnSync(["pkill", "-KILL", "-u", String(process.getuid!()), "-x", "yes"]);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    stopHogs();
    process.exit(130);
  });
}

function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

async function runOnce(step: Step, run: number) {
  const seed = seeded ? (seedList ? seedList[(run - 1) % seedList.length] : seedBase + run) : null;
  const dir = join(OUT, "logs", round, variant, step.id);
  mkdirSync(dir, { recursive: true });
  const tag = String(run).padStart(3, "0") + (seed === null ? "" : "-seed" + seed);
  const log = join(dir, tag + ".log");
  const junit = join(dir, tag + ".xml");

  let cmd = step.cmd;
  if (step.runner === "bun") {
    if (extraBun) cmd += " " + extraBun;
    if (seed !== null) cmd += " --randomize --seed=" + seed;
    cmd += " --reporter=junit --reporter-outfile=" + shellQuote(junit);
  } else {
    if (extraVitest) cmd += " " + extraVitest;
    if (seed !== null) cmd += " --sequence.shuffle --sequence.seed=" + seed;
    cmd += " --reporter=default --reporter=junit --outputFile.junit=" + shellQuote(junit);
  }

  // The child sees what a GitHub runner would: CI=true, the pinned Bun first
  // on PATH, and none of this machine's Node tuning.
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete env.NODE_OPTIONS;
  delete env.NODE_COMPILE_CACHE;
  delete env.FES_ACCESS_MODE;
  delete env.TZ;
  env.PATH = BUN_BIN + ":" + env.PATH;
  env.CI = "true";
  env.FORCE_COLOR = "0";
  env.NO_COLOR = "1";
  Object.assign(env, step.env ?? {}, extraEnv);

  const cwd = join(WT, step.cwd);
  const up = uptime();
  const loadBefore = loadavg();
  const busy0 = busySeconds();
  const started = new Date();
  const t0 = performance.now();
  const shell = "exec nice -n " + testNice + " " + cmd + " > " + shellQuote(log) + " 2>&1";
  const proc = Bun.spawn(["bash", "-c", shell], { cwd, env, stdout: "ignore", stderr: "ignore" });
  let timedOut = false;
  const killer = setTimeout(() => {
    timedOut = true;
    proc.kill("SIGKILL");
  }, runTimeoutS * 1000);
  const exit = await proc.exited;
  clearTimeout(killer);
  const duration = (performance.now() - t0) / 1000;
  const busy = busySeconds() - busy0;
  const ru = proc.resourceUsage();
  const childCpu = ru ? Number(ru.cpuTime.total) / 1e6 : null;

  const parsed = existsSync(junit) ? parseJunit(readFileSync(junit, "utf8"), step.runner) : null;
  let failures: Failure[] = parsed?.failures ?? [];
  if (exit !== 0 && failures.length === 0) {
    // The run failed outside a test case (crash, unhandled error, no report).
    failures = scrapeLog(existsSync(log) ? readFileSync(log, "utf8") : "", timedOut);
  }

  const record = {
    round,
    variant,
    step: step.id,
    run,
    seed,
    cmd,
    cwd: step.cwd,
    env: { ...(step.env ?? {}), ...extraEnv },
    hog: hogCount ? { count: hogCount, nice: hogNice } : null,
    nice: testNice,
    started: started.toISOString(),
    duration_s: Number(duration.toFixed(3)),
    exit,
    timed_out: timedOut,
    pass: exit === 0,
    tests: parsed?.tests ?? null,
    failed: parsed?.failed ?? null,
    skipped: parsed?.skipped ?? null,
    failures,
    slowest: parsed?.slowest ?? [],
    uptime: up,
    load_before: loadBefore,
    load_after: loadavg(),
    cpu_busy_s: Number(busy.toFixed(2)),
    cpu_child_s: childCpu === null ? null : Number(childCpu.toFixed(2)),
    // Share of the machine's CPU time, during this run, that went to something other than the run.
    cpu_other_frac:
      childCpu === null ? null : Number((Math.max(0, busy - childCpu) / (duration * NCPU)).toFixed(3)),
    log,
    junit,
  };
  mkdirSync(join(OUT, "results"), { recursive: true });
  appendFileSync(join(OUT, "results", round + ".jsonl"), JSON.stringify(record) + "\n");
  const names = failures.map((f) => f.file + " :: " + f.name).join(" | ");
  console.log(
    [
      new Date().toISOString().slice(11, 19),
      round + "/" + variant,
      step.id,
      "#" + run + (seed === null ? "" : " seed=" + seed),
      exit === 0 ? "PASS" : "FAIL(" + exit + ")",
      duration.toFixed(1) + "s",
      "load " + loadBefore,
      "other-cpu " + (record.cpu_other_frac ?? "?"),
      names ? "<< " + names.slice(0, 400) : "",
    ].join("  "),
  );
}

const batchStart = uptime();
console.log("batch start: " + round + "/" + variant + "  steps=" + steps.map((s) => s.id).join(",") + "  runs=" + runs);
console.log("uptime: " + batchStart);
try {
  if (hogCount) {
    startHogs();
    await Bun.sleep(3000);
    console.log("hogs: " + hogCount + " x yes at nice " + hogNice + "  uptime: " + uptime());
  }
  for (let run = 1; run <= runs; run++) {
    for (const step of steps) await runOnce(step, run);
  }
} finally {
  stopHogs();
}
const batchEnd = uptime();
console.log("uptime: " + batchEnd);
appendFileSync(
  join(OUT, "results", "batches.jsonl"),
  JSON.stringify({
    round,
    variant,
    steps: steps.map((s) => s.id),
    runs,
    hog: hogCount ? { count: hogCount, nice: hogNice } : null,
    env: extraEnv,
    uptime_start: batchStart,
    uptime_end: batchEnd,
    ended: new Date().toISOString(),
  }) + "\n",
);
