import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { ISSUER } from "./clerk";
import { PLATFORM_ADMIN_ID, WEBHOOK_SECRET } from "./people";
import { baseURL, CONVEX_SITE_URL, CONVEX_URL, OUTSIDE_URL } from "./server";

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
  CLERK_JWT_ISSUER_DOMAIN: ISSUER,
  CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET,
  FES_ACCESS_MODE: "invite_only",
  FES_PLATFORM_ADMIN_USER_IDS: PLATFORM_ADMIN_ID,
  FES_DIRECTORY_MCP_URL: "https://fes.directory/mcp/fes",
  MCP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  MODEL_KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  OPENROUTER_API_KEY: "e2e",
  SITE_URL: baseURL,
};

/** Starts an empty backend and gives it the functions in this checkout. */
export async function startBackend({ folder, certificate }: { folder: string; certificate: string }) {
  const binary = await download();
  const instance = ["--instance-name", "anonymous-e2e", "--instance-secret", randomBytes(32).toString("hex")];
  const adminKey = execFileSync(binary, ["keygen", "admin-key", ...instance]).toString().trim();

  const log = join(folder, "backend.log");
  const output = openSync(log, "a");
  spawn(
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
      },
      stdio: ["ignore", output, output],
    },
  ).once("exit", (code) => {
    console.error(`The Convex backend stopped with ${code}. Its log: ${log}`);
    process.exit(1);
  });
  await answers(`${CONVEX_URL}/version`);

  const cli = { CONVEX_SELF_HOSTED_URL: CONVEX_URL, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey };
  writeFileSync(join(folder, "convex.env"), envFile(cli), { mode: 0o600 });
  const functionEnv = join(folder, "functions.env");
  writeFileSync(functionEnv, envFile(FUNCTION_ENV), { mode: 0o600 });

  /* CI=1 keeps the CLI from asking questions and from editing the repo. */
  const convex = (...args: string[]) =>
    promisify(execFile)("bunx", ["convex", ...args], {
      cwd: BACKEND_PACKAGE,
      env: { ...process.env, ...cli, CI: "1" },
    });
  await convex("env", "set", "--from-file", functionEnv);
  await convex("dev", "--once", "--typecheck", "disable", "--codegen", "disable");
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
    .map(([name, value]) => `${name}="${value}"\n`)
    .join("");
}
