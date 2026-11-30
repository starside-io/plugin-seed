#!/usr/bin/env node
// Builds a demo silo for screenshots, from scratch, every run.
//
//   node scripts/demo-seed.example.mjs
//
// An example to copy and grow: put your copy in .claude/ (untracked) and
// replace the notes below with whatever makes your plugin's screens look
// lived in.
//
// It deletes .claude/demo-silo (seedling.db, host.db and their sidecars),
// starts a demo host on port 4341 with every path environment variable pointed
// into that folder, and seeds it through the host's own API: POST /rpc with
// sample.add, the same validated and audited path the UI takes. No SQL is
// written here. Then it stops the host it started. Everything in it is
// invented.
//
// Requirements: a build first (pnpm build). Nothing else to install.
// It never touches the owner's real files: both database paths are set
// explicitly to the demo folder, and it refuses to run while something already
// answers on the demo port.
//
// Afterwards, start the demo host again for a look or for
// scripts/demo-shots.example.mjs, with the same environment (printed at the
// end), for example from a .claude/launch.json entry.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SILO = join(ROOT, ".claude", "demo-silo");
const DB = join(SILO, "seedling.db");
const HOST_DB = join(SILO, "host.db");
const CLAUDE_CONFIG = join(SILO, "claude-config");
const APP_DIR = join(SILO, "Applications");
const CLI = join(ROOT, "apps", "cli", "dist", "cli.js");
const PORT = 4341;
const BASE = `http://127.0.0.1:${PORT}`;

const DEMO_ENV = {
  SEEDLING_PORT: String(PORT),
  SEEDLING_DB_PATH: DB,
  SEEDLING_HOST_DB_PATH: HOST_DB,
  SEEDLING_APP_DIR: APP_DIR,
  CLAUDE_CONFIG_DIR: CLAUDE_CONFIG,
};

/** Invented notes, oldest first. */
const NOTES = [
  "Order two more shelf brackets for the workshop wall.",
  "The harbour ferry leaves at 07:40 on weekdays and 09:10 on Sundays.",
  "Repot the lemon tree once the frost is over.",
  "Borrowed the long ladder from next door. Return it by Friday.",
  "The blue notebook has the measurements for the garden gate.",
  "Sourdough: 72 percent hydration worked better than 78.",
  "Renew the library card before the end of the month.",
  "Bike service booked at Fernhill Cycles, Tuesday at 10:00.",
];

// Refuse to run against anything but the demo folder.
for (const value of [DB, HOST_DB]) {
  if (!value.includes(join(".claude", "demo-silo"))) throw new Error(`Refusing a path outside the demo silo: ${value}`);
}
if (!existsSync(CLI)) throw new Error(`Missing ${CLI}. Run pnpm build first.`);

async function health() {
  try {
    const response = await fetch(`${BASE}/health`);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

// A host already on the demo port has the demo files open. Deleting them
// under it would leave it writing to files that are gone.
if (await health()) {
  throw new Error(`Something already answers on ${BASE}. Stop that host first, then run this again.`);
}

// Start clean: the whole demo folder goes.
rmSync(SILO, { recursive: true, force: true });
mkdirSync(SILO, { recursive: true });
mkdirSync(APP_DIR, { recursive: true });

// What the Settings screen reads for "the plugin is installed": an invented
// plugin record in a demo config folder, so the host never reads the real one.
mkdirSync(join(CLAUDE_CONFIG, "plugins"), { recursive: true });
writeFileSync(
  join(CLAUDE_CONFIG, "plugins", "installed_plugins.json"),
  JSON.stringify({ version: 2, plugins: { "seedling@seedling": [{ scope: "user", version: "0.0.1" }] } }, null, 2),
);

async function rpc(tool, input) {
  const response = await fetch(`${BASE}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool, input }),
  });
  const answer = await response.json();
  if (!answer.ok) {
    throw new Error(`${tool} failed: ${answer.error?.code ?? response.status} ${answer.error?.message ?? ""}`);
  }
  return answer.result;
}

const host = spawn(process.execPath, [CLI, "serve", "--port", String(PORT)], {
  cwd: ROOT,
  env: { ...process.env, ...DEMO_ENV },
  stdio: ["ignore", "pipe", "pipe"],
});
let hostOut = "";
host.stdout.on("data", (chunk) => (hostOut += chunk));
host.stderr.on("data", (chunk) => (hostOut += chunk));

try {
  const until = Date.now() + 30_000;
  let up = null;
  while (!up && Date.now() < until) {
    if (host.exitCode !== null) throw new Error(`The demo host exited before it answered.\n${hostOut}`);
    up = await health();
    if (!up) await new Promise((done) => setTimeout(done, 250));
  }
  if (!up) throw new Error(`The demo host did not answer on ${BASE} within 30 seconds.\n${hostOut}`);
  if (up.silo !== DB) throw new Error(`The host on ${BASE} opened ${up.silo}, not the demo silo.`);

  for (const text of NOTES) {
    await rpc("sample.add", { text });
  }
  const listed = await rpc("sample.list", {});
  console.log(`Seeded ${listed.total} notes into ${DB}`);
} finally {
  // Stop only the host this script started.
  if (host.exitCode === null) {
    host.kill("SIGTERM");
    await new Promise((done) => host.once("exit", done));
  }
}

console.log("\nTo look at it, start the demo host with this environment:\n");
for (const [name, value] of Object.entries(DEMO_ENV)) console.log(`  ${name}=${value}`);
console.log(`\n  node apps/cli/dist/cli.js serve --port ${PORT}\n`);
