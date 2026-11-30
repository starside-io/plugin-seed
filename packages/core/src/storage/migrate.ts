import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Applying the migrations at boot, so the host can open a file that is not
 * there yet.
 *
 * A migration is one `.sql` file in the migrations folder. They run in name
 * order, each inside its own transaction, and each is recorded with the
 * sha256 of its file. A file that was applied and then edited is reported,
 * never run again: write a new migration instead.
 */

const MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS "_migrations" (
    "name"       TEXT PRIMARY KEY NOT NULL,
    "checksum"   TEXT NOT NULL,
    "applied_at" TEXT NOT NULL
)`;

/** Where the migrations live, beside this file in `src` and in `dist`. */
export function defaultMigrationsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "migrations");
}

export interface Migration {
  /** The file name without `.sql`. */
  name: string;
  sql: string;
  /** The sha256 of the file. */
  checksum: string;
}

export function readMigrations(dir: string = defaultMigrationsDir()): Migration[] {
  if (!existsSync(dir)) {
    throw new Error(
      `No migrations at ${dir}. A build carries them beside the compiled storage module: see scripts/copy-sql.mjs.`,
    );
  }

  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .map((file) => {
      const sql = readFileSync(join(dir, file), "utf8");
      return {
        name: file.slice(0, -".sql".length),
        sql,
        checksum: createHash("sha256").update(sql).digest("hex"),
      };
    });
}

export interface MigrateResult {
  /** Migrations this call ran. */
  applied: string[];
  alreadyApplied: string[];
  /** Names in the file that this build does not have a migration for. */
  unknown: string[];
  /** Names whose file changed since it was applied. */
  changed: string[];
}

/**
 * Brings one file up to date. Safe to call on every boot: a file that is
 * already current comes back with nothing applied.
 */
export function migrateSilo(path: string, options: { migrationsDir?: string } = {}): MigrateResult {
  mkdirSync(dirname(path), { recursive: true });

  const migrations = readMigrations(options.migrationsDir ?? defaultMigrationsDir());
  const db = new DatabaseSync(path);

  try {
    // busy_timeout first: several processes open the same file at once (one
    // MCP server per session, a serve beside them), and the journal mode
    // statement takes a lock that would otherwise fail at once rather than
    // wait for the process holding it.
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    // Off while the schema is built: a script may create a table that
    // references one created further down.
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(MIGRATIONS_TABLE);

    const recorded = new Map(
      (db.prepare(`SELECT "name", "checksum" FROM "_migrations"`).all() as Array<Record<string, unknown>>).map(
        (row) => [String(row["name"]), String(row["checksum"])],
      ),
    );

    const result: MigrateResult = { applied: [], alreadyApplied: [], unknown: [], changed: [] };

    for (const migration of migrations) {
      const seen = recorded.get(migration.name);
      if (seen !== undefined) {
        result.alreadyApplied.push(migration.name);
        if (seen !== migration.checksum) result.changed.push(migration.name);
        continue;
      }

      // IMMEDIATE takes the write lock before anything is read, and the row
      // is read again under it: two processes starting on a fresh file at
      // once apply each migration once, the second finding it recorded.
      db.exec("BEGIN IMMEDIATE");
      const appliedMeanwhile = db
        .prepare(`SELECT "checksum" FROM "_migrations" WHERE "name" = ?`)
        .get(migration.name) as Record<string, unknown> | undefined;
      if (appliedMeanwhile !== undefined) {
        db.exec("COMMIT");
        result.alreadyApplied.push(migration.name);
        if (String(appliedMeanwhile["checksum"]) !== migration.checksum) result.changed.push(migration.name);
        continue;
      }
      try {
        db.exec(migration.sql);
        db.prepare(`INSERT INTO "_migrations" ("name", "checksum", "applied_at") VALUES (?, ?, ?)`).run(
          migration.name,
          migration.checksum,
          new Date().toISOString(),
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw new Error(
          `Migration "${migration.name}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      result.applied.push(migration.name);
    }

    const known = new Set(migrations.map((migration) => migration.name));
    for (const name of recorded.keys()) {
      if (!known.has(name)) result.unknown.push(name);
    }

    return result;
  } finally {
    db.close();
  }
}
