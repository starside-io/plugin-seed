import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";

import { resolveDbPath } from "./paths.js";

/** The module's silo handle. The kit and the host pass it around without looking inside. */
export type Silo = DatabaseSync;

export interface OpenSiloOptions {
  /** The file to open. Defaults to the platform path, or SEEDLING_DB_PATH. */
  path?: string;
  /** Create the containing directory if it is missing. On by default. */
  createDir?: boolean;
}

/**
 * Opens the silo and proves the pragmas took before handing it over.
 *
 * WAL gives concurrent readers and one writer at a time, and busy_timeout
 * makes a second process wait for the writer rather than fail.
 *
 * This opens a file as it is. The host brings it up to date with migrateSilo
 * first, so a file that is not there yet is created and migrated on first run.
 */
export function openSilo(options: OpenSiloOptions = {}): Silo {
  const path = options.path ?? resolveDbPath();
  if (options.createDir !== false) {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");

    const pragma = (name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
    const mode = pragma("journal_mode");
    if (mode !== "wal") throw new Error(`The silo at ${path} is in journal mode "${String(mode)}", not WAL.`);
    if (pragma("foreign_keys") !== 1) throw new Error(`The silo at ${path} did not turn foreign keys on.`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
