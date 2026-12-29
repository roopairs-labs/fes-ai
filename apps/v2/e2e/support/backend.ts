import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { ACME_JOBS_CONFIG } from "./acme-jobs";
import { ISSUER } from "./clerk";
import { FES_DATA_ENV } from "./fes-data";
import { PLATFORM_ADMIN_ID, WEBHOOK_SECRET } from "./people";
import { PLANS_URL } from "./plans";
import { baseURL, CONVEX_SITE_URL, CONVEX_URL, OUTSIDE_URL } from "./server";
import {
  AI_OFF_CODE,
  CHECKED_TRACKER_URL,
  MARKED_PATH,
  MARKERS,
  OPENED_RECORD_META,
  TRACKER_APPROVED_FIELDS_META,
  TRACKER_URL,
} from "./tracker";

/* Convex's own open source backend, the one `convex dev` runs locally. Pinned
   with its checksum, because CI runs what it downloads. */
const VERSION = "precompiled-2026-12-21-26984c6";
const BUILDS: Record<string, { target: string; sha256: string }> = {
  "linux-x64": {
    target: "x86_64-unknown-linux-gnu",
    sha256: "8020335d94d53b349d02deacf1e1e40e8789609f8daf8454822f5e5cfd61773e",
  },
  "darwin-arm64": {
    target: "aarch64-apple-darwin",
    sha256: "8cd3d17bde397cea7fdd1e44e9ddba552c361b54491cdbd87f546044a6009f0a",
  },
};

const BACKEND_PACKAGE = resolve("../../packages/backend");

/** The production settings, with test values. Billing, web search and memory
 *  stay off here because they are off in production. */
const FUNCTION_ENV = {
  AI_PLAN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  CLERK_JWT_ISSUER_DOMAIN: ISSUER,
  CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET,
  COMPOSIO_API_KEY: "e2e",
  FES_ACCESS_MODE: "invite_only",
  FES_CONNECTED_APPS: JSON.stringify([
    ...ACME_JOBS_CONFIG,
    {
      mcpUrl: `${TRACKER_URL}/mcp`,
      aiOff: { codes: [AI_OFF_CODE] },
      openedRecord: { metaKey: OPENED_RECORD_META },
      partialApprovals: { update_job: { changes: "changes", metaKey: TRACKER_APPROVED_FIELDS_META } },
    },
    { mcpUrl: CHECKED_TRACKER_URL, checkSignIn: true },
    { mcpUrl: `${TRACKER_URL}${MARKED_PATH}`, answerBlock: MARKERS },
  ]),
  FES_PLATFORM_ADMIN_USER_IDS: PLATFORM_ADMIN_ID,
  FES_DIRECTORY_MCP_URL: "https://fes.directory/mcp/fes",
  MCP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  MODEL_KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  OPENROUTER_API_KEY: "e2e",
  SITE_URL: baseURL,
};

/** Turns invite emails on. That is for the whole backend, so the tests that
 *  need them get a run of their own. */
const INVITE_EMAIL_ENV = {
  FES_INVITE_EMAIL: "on",
  RESEND_API_KEY: "e2e",
  RESEND_FROM_EMAIL: "FES AI <invites@example.com>",
};

/** Lets people connect an AI plan, from a made-up provider (plans.ts). Off in
 *  production, so the tests that need it get a run of their own. */
const AI_PLANS_ENV = {
  FES_AI_PLANS: "chatgpt,grok,claude",
  FES_AI_PLANS_STAND_IN: PLANS_URL,
};

/** Lets people save OpenAI and Anthropic keys. Off in production, and it moves
 *  the keys on the Models page, so the tests that need it get a run of their
 *  own. */
const OWN_KEYS_ENV = { FES_OWN_KEYS: "openai,anthropic" };

/** Lets an owner save a workspace key. Off unless this run asks, matching
 *  the switch in production, so those tests get a run of their own. */
const COMPANY_KEY_ENV = {
  FES_COMPANY_KEY: "on",
};

/** Turns billing on, against the Autumn stand-in (autumn.ts), with one
 *  customer for each workspace. */
const BILLING_ENV = {
  AUTUMN_SECRET_KEY: "browser-fixture-only",
  FES_WORKSPACE_BILLING: "on",
};

const GATE_ENV = {
  FES_GATE_THINKING: "on",
  FES_GATE_SEARCH: "on",
  FES_GATE_IMAGES: "on",
  FES_GATE_LARGE_MODELS: "on",
  FES_GATE_LARGE_UPLOADS: "on",
  FES_GATE_COMPACTION: "on",
};

const REMAINING_GATE_ENV = {
  FES_GATE_CONNECTED_APPS: "on",
  FES_GATE_CUSTOM_SERVERS: "on",
  FES_GATE_SKILLS: "on",
  FES_GATE_ARTIFACTS: "on",
  FES_GATE_MEMORY: "on",
  FES_GATE_LOCKED_CHATS: "on",
};

/** Starts an empty backend and gives it the functions in this checkout. */
export async function startBackend({ folder, certificate }: { folder: string; certificate: string }) {
  const binary = await download();
  const instance = ["--instance-name", "anonymous-e2e", "--instance-secret", randomBytes(32).toString("hex")];
  const adminKey = execFileSync(binary, ["keygen", "admin-key", ...instance]).toString().trim();

  const log = join(folder, "backend.log");
  const output = openSync(log, "a");
  const backend = spawn(
    binary,
    [
      ...instance,
      ...["--interface", "127.0.0.1"],
      ...["--port", new URL(CONVEX_URL).port],
      ...["--site-proxy-port", new URL(CONVEX_SITE_URL).port],
      ...["--local-storage", join(folder, "storage")],
      /* Every fetch a function makes goes here, and nowhere else. */
      ...["--convex-http-proxy", OUTSIDE_URL],
      /* As in production: the browser gets "Server Error", not the details. */
      "--redact-logs-to-client",
      "--disable-beacon",
      join(folder, "db.sqlite3"),
    ],
    {
      env: {
        ...process.env,
        SSL_CERT_FILE: certificate,
        /* Convex stops a query or mutation after one second. Healthy ones
           take longer than that here once a few browsers share the machine. */
        DATABASE_UDF_USER_TIMEOUT_SECONDS: "10",
        /* Room for memory that earlier functions left behind. With the usual
           32 MB, the backend now and then refuses to start a chat reply. */
        ISOLATE_MAX_HEAP_EXTRA_SIZE: String(256 * 1024 * 1024),
      },
      stdio: ["ignore", output, output],
    },
  );
  backend.once("exit", (code) => {
    console.error(`The Convex backend stopped with ${code}. Its log: ${log}`);
    process.exit(1);
  });
  /* If the start fails further on, it must not keep the ports. */
  process.once("exit", () => backend.kill());
  await answers(`${CONVEX_URL}/version`);

  const target = join(folder, "convex.env");
  const cli = { CONVEX_SELF_HOSTED_URL: CONVEX_URL, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey };
  writeFileSync(target, envFile(cli), { mode: 0o600 });
  const functionEnv = join(folder, "functions.env");
  const settings = {
    ...FUNCTION_ENV,
    ...(process.env.E2E_INVITE_EMAIL === "on" ? INVITE_EMAIL_ENV : {}),
    ...(process.env.E2E_BILLING === "on" ? BILLING_ENV : {}),
    ...(process.env.E2E_CAPABILITY_GATES ? { EXA_API_KEY: "e2e" } : {}),
    ...(process.env.E2E_CAPABILITY_GATES === "on" ? GATE_ENV : {}),
    ...(process.env.E2E_REMAINING_GATES === "on" ? REMAINING_GATE_ENV : {}),
    ...(process.env.E2E_AI_PLANS === "on" ? AI_PLANS_ENV : {}),
    ...(process.env.E2E_OWN_KEYS === "on" ? OWN_KEYS_ENV : {}),
    ...(process.env.E2E_COMPANY_KEY === "on" ? COMPANY_KEY_ENV : {}),
    ...(process.env.E2E_FES_DATA === "on" ? FES_DATA_ENV : {}),
  };
  writeFileSync(functionEnv, envFile(settings), { mode: 0o600 });

  /* Always with --env-file. Without it the CLI prefers a deploy key from the
     shell or an .env.local, and would push to that key's real deployment.
     CI=1 keeps it from asking questions. */
  const convex = (...args: string[]) =>
    promisify(execFile)("bunx", ["convex", ...args, "--env-file", target], {
      cwd: BACKEND_PACKAGE,
      env: { ...process.env, CI: "1" },
    });
  await convex("env", "set", "--from-file", functionEnv);
  await convex("deploy", "--typecheck", "disable", "--codegen", "disable");
}

async function download(): Promise<string> {
  const machine = `${process.platform}-${process.arch}`;
  const build = BUILDS[machine];
  if (!build) throw new Error(`No Convex backend is pinned for ${machine}. Add it to BUILDS in backend.ts.`);

  const home = join(homedir(), ".cache", "fes-ai-e2e", VERSION);
  const binary = join(home, "convex-local-backend");
  if (existsSync(binary)) return binary;

  const url = `https://github.com/get-convex/convex-backend/releases/download/${VERSION}/convex-local-backend-${build.target}.zip`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Downloading the Convex backend failed with ${response.status}: ${url}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (sha256 !== build.sha256) throw new Error(`${url} has checksum ${sha256}, not the pinned ${build.sha256}.`);

  /* Unpacked beside its final place and then moved, so an interrupted run
     never leaves half a binary behind. */
  const unpacked = `${home}.${process.pid}`;
  mkdirSync(unpacked, { recursive: true });
  writeFileSync(join(unpacked, "backend.zip"), archive);
  execFileSync("unzip", ["-q", "backend.zip"], { cwd: unpacked });
  rmSync(join(unpacked, "backend.zip"));
  renameSync(unpacked, home);
  return binary;
}

async function answers(url: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const up = await fetch(url).then((response) => response.ok, () => false);
    if (up) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Nothing answered at ${url} within 10 seconds.`);
}

function envFile(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([name, value]) => `${name}='${value}'\n`)
    .join("");
}
