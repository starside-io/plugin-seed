import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { processAlive, startMiniHost, type MiniHost } from "@seedling/mini-host";

import type { Io } from "../src/main.js";
import { hostModule } from "../src/module.js";

/**
 * What the CLI tests share: a throwaway folder per test with every path the
 * CLI reads pointed into it, an Io that keeps what was printed, and the CLI
 * as a real process. Every name is invented.
 */

export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = join(APP_ROOT, "..", "..");

export interface Captured extends Io {
  stdout: string;
  stderr: string;
  dir: string;
  /** The update check's request, for the hook. */
  fetch?: typeof fetch;
}

export function throwawayIo(dir: string = mkdtempSync(join(tmpdir(), "seedling-test-cli-"))): Captured {
  const io: Captured = {
    dir,
    stdout: "",
    stderr: "",
    env: {
      ...process.env,
      SEEDLING_DB_PATH: join(dir, "seedling.db"),
      SEEDLING_HOST_DB_PATH: join(dir, "host.db"),
      SEEDLING_UI_DIR: join(dir, "ui"),
      SEEDLING_APP_DIR: join(dir, "Applications"),
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
    },
    cwd: dir,
    out: (text) => {
      io.stdout += text;
    },
    err: (text) => {
      io.stderr += text;
    },
  };
  return io;
}

export async function withHost<T>(io: Captured, run: (host: MiniHost) => Promise<T>): Promise<T> {
  const host = await startMiniHost({ module: hostModule, env: io.env });
  try {
    return await run(host);
  } finally {
    await host.close();
  }
}

const children: ChildProcess[] = [];

/** The CLI from source, in its own process. */
export function spawnCli(args: string[], env: NodeJS.ProcessEnv, stdin: "ignore" | "pipe" = "ignore"): ChildProcess {
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: APP_ROOT,
    env,
    stdio: [stdin, "pipe", "pipe"],
  });
  children.push(child);
  return child;
}

/** Resolves with everything seen so far once stdout matches. */
export function waitFor(child: ChildProcess, pattern: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    let seen = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      seen += chunk.toString();
      if (pattern.test(seen)) resolve(seen);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      seen += chunk.toString();
    });
    child.once("exit", (code) => reject(new Error(`exited ${code}: ${seen}`)));
  });
}

/** Runs a command to its end, with optional stdin. */
export function runProcess(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.stdin ?? "");
  });
}

/** A port the OS just had free. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Stops a pid this test started, by its exact pid, and waits for it. */
export async function stopPid(pid: number): Promise<void> {
  if (!processAlive(pid)) return;
  process.kill(pid, "SIGTERM");
  const by = Date.now() + 10_000;
  while (processAlive(pid) && Date.now() < by) await new Promise((done) => setTimeout(done, 100));
}

/** Stops every CLI process spawnCli started, by handle. */
export async function stopChildren(): Promise<void> {
  for (const child of children.splice(0)) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) await stopPid(child.pid);
  }
}
