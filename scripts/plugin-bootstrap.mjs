#!/usr/bin/env node
// Makes a plugin install runnable.
//
// A plugin installed from the marketplace is a checkout of this repo with no
// node_modules and no build output, because neither is committed. This script
// is what .mcp.json and hooks/hooks.json run instead of the built files: it
// builds the checkout the first time, then hands over to the CLI.
//
//   node scripts/plugin-bootstrap.mjs mcp            build if needed, then serve MCP on stdio
//   node scripts/plugin-bootstrap.mjs hook <event>   a plugin hook: session-start,
//                                                    pre-compact or session-end (the
//                                                    Claude Code spelling, SessionStart
//                                                    and so on, is accepted too). Not
//                                                    built yet: start the build in the
//                                                    background and, at session-start
//                                                    only, say so. Built: hand stdin to
//                                                    `seedling hook <event>`.
//   node scripts/plugin-bootstrap.mjs build          build now, in the foreground, UI included
//
// No dependencies of its own: it has to run before there are any. stdout is the
// MCP protocol in `mcp` mode and the hook payload in `hook` mode, so every
// line meant for a person goes to stderr or to the log.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lockDir = join(root, ".plugin-build.lock");
const logPath = join(root, ".plugin-build.log");

/** The CLI every mode hands over to once the checkout is built. */
const CLI = join(root, "apps/cli/dist/cli.js");

/**
 * What a plugin session needs: the kit, the module, the host with its MCP
 * server, the built UI that `seedling serve` hands out and /seedling:open
 * opens, and the CLI. `pnpm build` builds them all; a checkout built before
 * one of them existed is built again, once.
 */
const OUTPUTS = [
  "packages/kit/dist/index.js",
  "packages/core/dist/index.js",
  "packages/mini-host/dist/index.js",
  "packages/ui/dist/index.html",
  "apps/cli/dist/cli.js",
];

/** A build that has not finished in this long is taken to have died. */
const STALE_LOCK_MS = 15 * 60_000;

function built() {
  return OUTPUTS.every((path) => existsSync(join(root, path)));
}

function building() {
  if (!existsSync(lockDir)) return false;
  if (Date.now() - statSync(lockDir).mtimeMs > STALE_LOCK_MS) {
    rmSync(lockDir, { recursive: true, force: true });
    return false;
  }
  return true;
}

/**
 * pnpm through corepack, which ships with Node 22, so nothing has to be
 * installed globally first. The version comes from packageManager in
 * package.json.
 */
function pnpm(args, out) {
  const result = spawnSync("corepack", ["pnpm", ...args], {
    cwd: root,
    stdio: ["ignore", out, out],
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", CI: "true" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pnpm ${args.join(" ")} failed (exit ${result.status}). Log: ${logPath}`);
  }
}

/**
 * Install, then build. Returns false if another build holds the lock. A
 * plugin whose module generates a database client adds that step between the
 * two (see docs/SPEC.md section 13).
 */
function build() {
  try {
    mkdirSync(lockDir);
  } catch {
    return false;
  }
  const out = openSync(logPath, "a");
  try {
    pnpm(["install", "--frozen-lockfile"], out);
    pnpm(["build"], out);
    return true;
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

async function waitForBuild(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (building() && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function ensureBuilt() {
  if (built()) return;
  if (building()) await waitForBuild(10 * 60_000);
  if (built()) return;
  process.stderr.write(
    "Seedling: first run, installing and building (a minute or two). Log: " + logPath + "\n",
  );
  if (!build()) await waitForBuild(10 * 60_000);
  if (!built()) throw new Error(`The build did not finish. Log: ${logPath}`);
}

/**
 * The MCP server: `seedling mcp` with this process's stdin and stdout, so the
 * protocol passes straight through. Resolves with the CLI's exit code.
 */
async function mcp() {
  await ensureBuilt();
  const child = spawn(process.execPath, [CLI, "mcp"], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  return new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

const HOOK_EVENTS = ["session-start", "pre-compact", "session-end"];

/**
 * Past this the CLI is stopped and the hook says nothing: inside the 10 and 5
 * second timeouts a hooks/hooks.json entry sets.
 */
const HOOK_TIMEOUT_MS = { "session-start": 9000, "pre-compact": 4500, "session-end": 4500 };

const BUILDING_TEXT =
  "Seedling was just installed and is building itself in the background (a minute or two; it needs Node 22.5 or later and a network connection). If the sample_* tools are not listed yet, they will be in the next session, or after /mcp reconnects the server.";

/** `SessionStart` and `session-start` name the same event. */
function eventName(value) {
  return String(value ?? "")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

/**
 * A plugin hook. Always exits 0, and stdout is the hook payload or nothing:
 * the CLI's stdout is passed on only when it exited cleanly.
 */
function hook(rawEvent) {
  const event = eventName(rawEvent);
  if (!HOOK_EVENTS.includes(event)) return 0;

  if (built()) {
    const result = spawnSync(process.execPath, [CLI, "hook", event], {
      stdio: ["inherit", "pipe", "ignore"],
      timeout: HOOK_TIMEOUT_MS[event],
      maxBuffer: 1024 * 1024,
    });
    if (result.status === 0 && result.stdout && result.stdout.length > 0) process.stdout.write(result.stdout);
    return 0;
  }

  // Not built yet: start the build where it will outlive this hook. Only the
  // session start says why the tools may not be there yet.
  if (!building()) {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "build"], {
      cwd: root,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  }
  if (event === "session-start") {
    process.stdout.write(
      `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: BUILDING_TEXT } })}\n`,
    );
  }
  return 0;
}

const mode = process.argv[2] ?? "mcp";
try {
  if (mode === "mcp") {
    process.exitCode = await mcp();
  } else if (mode === "hook") {
    process.exitCode = hook(process.argv[3]);
  } else if (mode === "build") {
    if (!built() && !build()) await waitForBuild(10 * 60_000);
    process.exitCode = built() ? 0 : 1;
  } else {
    process.stderr.write("Usage: plugin-bootstrap.mjs mcp | hook <session-start|pre-compact|session-end> | build\n");
    process.exitCode = 2;
  }
} catch (error) {
  process.stderr.write(`Seedling: ${error instanceof Error ? error.message : String(error)}\n`);
  // A hook never fails the session.
  process.exitCode = mode === "hook" ? 0 : 1;
}
