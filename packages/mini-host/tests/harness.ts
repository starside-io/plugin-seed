import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MODULE_ID, ModuleConfig, activate, parseConfig, storage, surfaceFingerprint, type Silo } from "@seedling/core";

import { startMiniHost, type MiniHost, type MiniHostOptions } from "../src/host.js";
import { hostLogPath } from "../src/logging.js";
import type { HostModule } from "../src/module.js";

/**
 * The sample module, handed to the host the way the CLI hands it over. Only
 * tests reach for the module here: nothing in src does.
 */
export const testModule: HostModule = {
  id: MODULE_ID,
  activate,
  surfaceFingerprint: () => surfaceFingerprint(),
  storage: {
    resolveDbPath: (env) => storage.resolveDbPath(env),
    migrateSilo: (path) => storage.migrateSilo(path),
    openSilo: (options) => storage.openSilo(options),
  },
  config: {
    parse: parseConfig,
    validate: (raw) => ModuleConfig.parse(raw),
  },
};

/** A throwaway folder for one pair of files. Every name in these tests is invented. */
export function throwawayDir(): string {
  return mkdtempSync(join(tmpdir(), "seedling-test-host-"));
}

export function filesIn(dir: string): { dbPath: string; hostDbPath: string } {
  return { dbPath: join(dir, "seedling.db"), hostDbPath: join(dir, "host.db") };
}

/** The env a child process gets: both files in the given directory. */
export function envFor(dir: string): NodeJS.ProcessEnv {
  const files = filesIn(dir);
  return { ...process.env, SEEDLING_DB_PATH: files.dbPath, SEEDLING_HOST_DB_PATH: files.hostDbPath };
}

export async function throwawayHost(
  options: Partial<MiniHostOptions> & { dir?: string } = {},
): Promise<MiniHost> {
  const { dir = throwawayDir(), ...rest } = options;
  return startMiniHost({ module: testModule, ...filesIn(dir), env: envFor(dir), ...rest });
}

export interface Added {
  note: { id: string; text: string; createdAt: string };
}

export async function addNote(host: MiniHost, text: string): Promise<Added> {
  return (await host.api.invoke("sample.add", { text })) as Added;
}

/** How many notes the silo holds, read past the tools so a test can check what a tool left behind. */
export function noteCount(host: MiniHost): number {
  const row = (host.silo as Silo).prepare(`SELECT COUNT(*) AS "total" FROM "note"`).get();
  return Number(row?.["total"] ?? 0);
}

/** The audit table of host.db, every column of every row, as one text. */
export function auditText(host: MiniHost): string {
  return JSON.stringify(host.host.db.prepare(`SELECT * FROM "audit"`).all());
}

/** host.log beside the given host.db, one parsed line per entry. Empty when nothing was logged. */
export function logLines(hostDbPath: string): Array<Record<string, unknown>> {
  let text: string;
  try {
    text = readFileSync(hostLogPath(hostDbPath), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
