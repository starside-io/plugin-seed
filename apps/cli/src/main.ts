import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { registry, storage } from "@seedling/core";
import { ToolError } from "@seedling/kit";
import {
  APP_NAME,
  HOST_VERSION,
  HostAlreadyRunning,
  PARENT_PID_ENV,
  UI_DIR_ENV,
  desktopAppStatus,
  healthPid,
  hostLockPath,
  hostLogPath,
  installDesktopApp,
  liveHostLock,
  logProcessErrors,
  openDesktopApp,
  processAlive,
  resolveHostDbPath,
  runStdioServer,
  serveMiniHost,
  sessionFromEnvironment,
  startMiniHost,
  type MiniHost,
} from "@seedling/mini-host";

import { readStdin, runHook } from "./hook.js";
import { MCP_INSTRUCTIONS, hostModule } from "./module.js";

/**
 * The command line.
 *
 *   seedling serve     one process: the silo, the ports, /rpc and /host
 *   seedling mcp       the same module over stdio, for an assistant
 *   seedling status    where the files are, and whether a host is running
 *   seedling tools     the surface, one line each
 *   seedling paths     where the files are, and nothing else
 *   seedling restart   stop the running host and start it again on this code
 *   seedling hook      one Claude Code plugin hook, reading its JSON on stdin
 *   seedling app       the desktop app: status, install from the release, open
 *
 * plus export, import and verify, kept small as a pattern: each goes through
 * the registry or a storage function of the module, and none builds SQL of
 * its own. There is no database server to start first: the files are opened
 * by whichever of these runs.
 *
 * This is the only place the module meets the host: module.ts builds the
 * module object, and every command that starts a host passes it in.
 */

export const USAGE = `seedling <command>

  serve [--port <n>]       Start the host: the UI, POST /rpc and /host, on
                           127.0.0.1 only. One at a time: refuses while
                           another host is running, and names it.
  restart                  Stop the running host and start it the same way
                           again, on the code as it is now.
  mcp                      Start the stdio MCP server for an assistant.
  status                   Where the files are and whether a host is running.
  tools                    List the tool surface.
  paths                    Print where the silo, host.db and the log are.
  export <file>            Write the notes to a JSON file.
  import <file>            Add the notes in an exported file to the silo.
                           Nothing is deleted.
  verify                   Check that the silo opens and its migrations are
                           the ones this build has.
  app [status|install|open]
                           The desktop app: whether it is installed, download
                           the build attached to this version's GitHub
                           release into ~/Applications (or SEEDLING_APP_DIR),
                           checked against its SHA-256, or open it. Apple
                           Silicon only. Only install reaches the network.
  hook <event>             One Claude Code plugin hook: session-start,
                           pre-compact or session-end. Reads the hook JSON on
                           stdin, prints the hook payload or nothing, and
                           always exits 0.
  help                     Print this.
`;

export interface Io {
  env: NodeJS.ProcessEnv;
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  /** All of stdin, for `hook`. Absent reads as empty. */
  stdin?: () => Promise<string>;
}

export const processIo: Io = {
  env: process.env,
  cwd: process.cwd(),
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  stdin: () => readStdin(),
};

function portFrom(argv: string[]): number | undefined {
  const index = argv.indexOf("--port");
  if (index === -1) return undefined;
  const value = Number(argv[index + 1]);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** The silo, host.db and the log, as the environment places them. Opens nothing. */
function pathsOf(env: NodeJS.ProcessEnv): { silo: string; hostDb: string; log: string } {
  const silo = storage.resolveDbPath(env);
  const hostDb = resolveHostDbPath(env, silo);
  return { silo, hostDb, log: hostLogPath(hostDb) };
}

/** A host over the files, for one command, without a socket. Its failures are logged as "cli". */
async function withHost<T>(io: Io, run: (host: MiniHost) => Promise<T>): Promise<T> {
  const host = await startMiniHost({ module: hostModule, env: io.env, source: "cli" });
  try {
    return await run(host);
  } finally {
    await host.close();
  }
}

/**
 * Runs one command. Returns the exit code, or -1 for a command that keeps
 * the process up (serve, mcp).
 */
export async function run(argv: string[], io: Io = processIo): Promise<number> {
  const command = argv[0] ?? "help";

  switch (command) {
    case "serve":
      return serve(argv, io);

    case "restart":
      return restartHost(io);

    case "mcp": {
      // stdout is the protocol here, so nothing else may write to it.
      await runStdioServer({
        module: hostModule,
        env: io.env,
        instructions: MCP_INSTRUCTIONS,
        session: sessionFromEnvironment(io.env, io.cwd),
      });
      return -1;
    }

    case "status":
      return status(io);

    case "tools": {
      // Straight from the registry: no file is opened to list what there is.
      for (const tool of registry.tools) {
        io.out(`${tool.kind.padEnd(9)} ${tool.name.padEnd(26)} ${tool.title}\n`);
      }
      return 0;
    }

    case "paths": {
      const paths = pathsOf(io.env);
      io.out(`silo     ${paths.silo}\nhost.db  ${paths.hostDb}\nlog      ${paths.log}\n`);
      return 0;
    }

    case "export":
      return exportCommand(argv, io);

    case "import":
      return importCommand(argv, io);

    case "verify":
      return verify(io);

    case "app":
      return desktopApp(argv[1] ?? "status", io);

    case "hook": {
      // stdout is the hook payload here, and a hook never fails the session:
      // runHook always answers 0, with its payload or with nothing.
      const stdin = io.stdin ? await io.stdin().catch(() => "") : "";
      return runHook(argv[1], stdin, io);
    }

    case "--help":
    case "-h":
    case "help": {
      io.out(USAGE);
      return 0;
    }

    default: {
      io.err(`Unknown command "${command}".\n\n${USAGE}`);
      return 2;
    }
  }
}

/**
 * The desktop app, for /seedling:open. Installing downloads the build
 * attached to the GitHub release for this build's version, and checks its
 * hash before it replaces anything. Nothing here opens the silo.
 */
async function desktopApp(action: string, io: Io): Promise<number> {
  const app = desktopAppStatus(io.env);
  const version = HOST_VERSION;

  switch (action) {
    case "status": {
      io.out(
        [
          `app        ${app.version ? `${app.version} at ${app.path}` : "not installed"}`,
          `available  ${app.supported ? version : "none: the app is built for Apple Silicon Macs only"}`,
          "",
        ].join("\n"),
      );
      return 0;
    }
    case "install": {
      io.out(`Downloading ${APP_NAME} ${version} from its GitHub release...\n`);
      const result = await installDesktopApp({ version, env: io.env });
      io.out(`${result.message}\n`);
      return result.ok ? 0 : 1;
    }
    case "open": {
      if (!app.version) {
        io.out(`${APP_NAME} is not installed. Run: seedling app install\n`);
        return 1;
      }
      await openDesktopApp(io.env);
      io.out(`Opened ${APP_NAME} ${app.version}.\n`);
      return 0;
    }
    default:
      io.err(`Unknown app action "${action}". Use status, install or open.\n`);
      return 2;
  }
}

/**
 * The built UI: SEEDLING_UI_DIR when set, else beside this binary in a
 * package (ui/), else the workspace's packages/ui/dist when run from a
 * checkout. A missing build is not fatal: the tools answer over /rpc and MCP
 * either way, and `/` says the UI is not built.
 */
export function uiDir(env: NodeJS.ProcessEnv): string {
  const override = env[UI_DIR_ENV]?.trim();
  if (override) return override;
  const here = dirname(fileURLToPath(import.meta.url));
  const packaged = resolve(here, "..", "ui");
  if (existsSync(join(packaged, "index.html"))) return packaged;
  return resolve(here, "..", "..", "..", "packages", "ui", "dist");
}

async function serve(argv: string[], io: Io): Promise<number> {
  // No flag means the host decides: SEEDLING_PORT, else the default.
  const port = portFrom(argv);
  const ui = uiDir(io.env);
  let running: Awaited<ReturnType<typeof serveMiniHost>>;
  try {
    running = await serveMiniHost({
      module: hostModule,
      env: io.env,
      uiDir: ui,
      ...(port === undefined ? {} : { port }),
    });
  } catch (error) {
    if (error instanceof HostAlreadyRunning) {
      io.err(`${error.message}\n`);
      return 3;
    }
    throw error;
  }
  // From here on, what nothing caught goes to host.log.
  logProcessErrors(running.host.logger);

  io.out(
    [
      `Seedling is up on ${running.url}`,
      `  silo     ${running.host.siloPath}`,
      `  host.db  ${running.host.hostPath}`,
      `  log      ${running.host.logPath}`,
      `  tools    ${running.host.api.describe().length}`,
      `  ui       ${existsSync(join(ui, "index.html")) ? join(ui, "index.html") : `not built (${ui})`}`,
      "",
      "Ctrl+C to stop.",
      "",
    ].join("\n"),
  );

  const stop = async () => {
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  process.on("SIGHUP", () => void stop());

  // Started by a desktop shell: go when it goes, even if it crashed and
  // never got to stop this process. No orphan keeps the silo open.
  const parent = Number(io.env[PARENT_PID_ENV]);
  if (Number.isInteger(parent) && parent > 1) {
    setInterval(() => {
      if (!processAlive(parent)) void stop();
    }, 2000).unref();
  }
  return -1;
}

async function status(io: Io): Promise<number> {
  const paths = pathsOf(io.env);
  const lock = await liveHostLock(hostLockPath(paths.hostDb));
  return withHost(io, async (host) => {
    io.out(
      [
        `silo        ${host.siloPath}`,
        `host.db     ${host.hostPath}`,
        `log         ${host.logPath}`,
        `host        ${lock ? `running on ${lock.url ?? "a port not bound yet"} (pid ${lock.pid})` : "not running"}`,
        `to review   ${host.store.listProposals("pending").length}`,
        `tools       ${host.api.describe().length}`,
        `version     ${HOST_VERSION}`,
        "",
      ].join("\n"),
    );
    return 0;
  });
}

/** How many notes one export holds at most: the most `sample.list` answers in one call. */
const EXPORT_LIMIT = 500;

interface ExportFile {
  version: 1;
  module: string;
  notes: Array<{ id: string; text: string; createdAt: string }>;
}

/**
 * The export pattern: one read through the registry, written as JSON. A
 * plugin replaces the tool and the shape with its own.
 */
async function exportCommand(argv: string[], io: Io): Promise<number> {
  const target = argv[1];
  if (!target || target.startsWith("--")) {
    io.err("Usage: seedling export <file.json>\n");
    return 2;
  }
  const path = resolve(io.cwd, target);
  return withHost(io, async (host) => {
    const listed = (await host.api.invoke("sample.list", { limit: EXPORT_LIMIT })) as {
      notes: ExportFile["notes"];
      total: number;
    };
    const file: ExportFile = { version: 1, module: hostModule.id, notes: listed.notes };
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
    io.out(`Wrote ${path}: ${listed.notes.length} of ${listed.total} notes.\n`);
    if (listed.total > listed.notes.length) {
      io.err(`Only the newest ${EXPORT_LIMIT} notes fit in one export. The rest were left out.\n`);
      return 1;
    }
    return 0;
  });
}

/**
 * The import pattern: each note goes back in through the write tool, oldest
 * first, so it is validated and audited like any other write. Nothing is
 * deleted, and each note gets a new id and the time of the import.
 */
async function importCommand(argv: string[], io: Io): Promise<number> {
  const target = argv[1];
  if (!target || target.startsWith("--")) {
    io.err("Usage: seedling import <file.json>\n");
    return 2;
  }
  const path = resolve(io.cwd, target);
  let file: Partial<ExportFile>;
  try {
    file = JSON.parse(readFileSync(path, "utf8")) as Partial<ExportFile>;
  } catch (error) {
    io.err(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (file.version !== 1 || file.module !== hostModule.id || !Array.isArray(file.notes)) {
    io.err(`${path} is not an export of this module. Nothing was written.\n`);
    return 1;
  }
  const notes = file.notes;

  return withHost(io, async (host) => {
    let added = 0;
    try {
      for (const note of [...notes].reverse()) {
        await host.api.invoke("sample.add", { text: note?.text });
        added += 1;
      }
    } catch (error) {
      if (error instanceof ToolError) {
        io.err(`${error.code}: ${error.message}\nStopped after ${added} of ${notes.length} notes.\n`);
        return 1;
      }
      throw error;
    }
    io.out(`Added ${added} notes to ${host.siloPath}.\n`);
    return 0;
  });
}

/**
 * Whether the silo is one this build can work on: it is brought up to date,
 * opened, and its migrations are compared with the ones this build has.
 */
async function verify(io: Io): Promise<number> {
  const path = storage.resolveDbPath(io.env);
  try {
    const result = storage.migrateSilo(path);
    storage.openSilo({ path }).close();
    const problems = [
      ...result.changed.map((name) => `  changed   ${name}: its file was edited after it was applied`),
      ...result.unknown.map((name) => `  unknown   ${name}: applied by a newer build than this one`),
    ];
    io.out(
      [
        `silo        ${path}`,
        `migrations  ${result.alreadyApplied.length + result.applied.length} applied${
          result.applied.length > 0 ? `, ${result.applied.length} of them just now` : ""
        }`,
        ...problems,
        problems.length === 0 ? "The silo opens and its migrations are current." : "The silo does not match this build.",
        "",
      ].join("\n"),
    );
    return problems.length === 0 ? 0 : 1;
  } catch (error) {
    io.err(`${path} could not be opened: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/**
 * Stops the live host and starts it again the way it was started, detached,
 * with its output beside host.db. Used after a change so a host left running
 * does not keep serving yesterday's code.
 */
async function restartHost(io: Io): Promise<number> {
  const lockPath = hostLockPath(pathsOf(io.env).hostDb);
  const live = await liveHostLock(lockPath);
  if (!live) {
    io.out("No host is running. Nothing to restart.\n");
    return 0;
  }
  if (live.owner === "desktop") {
    io.out(`The running host (pid ${live.pid}) belongs to the desktop app. Restart the app to restart it.\n`);
    return 0;
  }

  io.out(`Stopping the host on ${live.url ?? "?"} (pid ${live.pid})\n`);
  process.kill(live.pid, "SIGTERM");
  const stopBy = Date.now() + 15_000;
  while (processAlive(live.pid)) {
    if (Date.now() > stopBy) {
      io.err(`pid ${live.pid} did not stop within 15 seconds. Not starting another.\n`);
      return 1;
    }
    await new Promise((done) => setTimeout(done, 200));
  }

  // What the restarted host prints. host.log beside it is the structured log.
  const output = join(dirname(lockPath), "host.out");
  const out = openSync(output, "a");
  const child = spawn(live.execPath, [...live.execArgv, ...live.argv.slice(1)], {
    cwd: existsSync(live.cwd) ? live.cwd : io.cwd,
    env: { ...io.env, ...live.env },
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();

  const port = live.port;
  const upBy = Date.now() + 45_000;
  while (Date.now() < upBy) {
    if (port !== null && child.pid !== undefined && (await healthPid(port)) === child.pid) {
      io.out(`Restarted on ${live.url} (pid ${child.pid}). Output: ${output}\n`);
      return 0;
    }
    if (child.exitCode !== null) break;
    await new Promise((done) => setTimeout(done, 300));
  }
  io.err(`The host did not come back. What it printed is in ${output}\n`);
  return 1;
}
