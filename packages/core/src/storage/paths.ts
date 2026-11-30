import { homedir } from "node:os";
import { join } from "node:path";

/** The file name, with its two WAL sidecars. All three move together. */
export const DB_FILE_NAME = "seedling.db";

/** The folder under the platform's data directory. */
export const DATA_DIR_NAME = "seedling";

/** The env var that overrides the platform location, path to the file itself. */
export const DB_PATH_ENV = "SEEDLING_DB_PATH";

/**
 * Where the silo lives on this machine.
 *
 *   macOS   ~/Library/Application Support/seedling/seedling.db
 *   Linux   ${XDG_DATA_HOME:-~/.local/share}/seedling/seedling.db
 *
 * SEEDLING_DB_PATH overrides both, and points at the file rather than its
 * directory, so a test can hand over a throwaway path.
 */
export function resolveDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[DB_PATH_ENV]?.trim();
  if (override) return override;
  return join(resolveDataDir(env), DB_FILE_NAME);
}

/** The directory the file and its sidecars sit in. */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", DATA_DIR_NAME);
  }
  const xdg = env["XDG_DATA_HOME"]?.trim();
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".local", "share");
  return join(base, DATA_DIR_NAME);
}
