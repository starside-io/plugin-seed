import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { storage } from "../../src/index.js";
import { freshSiloPath } from "../test-host.js";

const { migrateSilo, openSilo, readMigrations, resolveDbPath } = storage;

describe("readMigrations", () => {
  it("reads the module's one migration, with the sha256 of its file", () => {
    const migrations = readMigrations();
    expect(migrations.map((migration) => migration.name)).toEqual(["0001_note"]);
    expect(migrations[0]!.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(migrations[0]!.sql).toContain(`CREATE TABLE "note"`);
  });

  it("reads .sql files in name order and skips anything else", () => {
    const dir = mkdtempSync(join(tmpdir(), "seedling-test-"));
    writeFileSync(join(dir, "0002_b.sql"), "SELECT 2;");
    writeFileSync(join(dir, "0001_a.sql"), "SELECT 1;");
    writeFileSync(join(dir, "notes.txt"), "Not a migration.");
    mkdirSync(join(dir, "0003_c.sql"));
    expect(readMigrations(dir).map((migration) => migration.name)).toEqual(["0001_a", "0002_b"]);
  });

  it("says where it looked when the folder is missing", () => {
    expect(() => readMigrations(join(tmpdir(), "seedling-test-nothing-here"))).toThrow(/No migrations at/);
  });
});

describe("migrateSilo", () => {
  it("creates a file that is not there yet and applies every migration", () => {
    const path = freshSiloPath();
    expect(existsSync(path)).toBe(false);

    expect(migrateSilo(path)).toEqual({ applied: ["0001_note"], alreadyApplied: [], unknown: [], changed: [] });
    expect(existsSync(path)).toBe(true);

    const db = new DatabaseSync(path);
    const columns = (db.prepare(`PRAGMA table_info("note")`).all() as Array<{ name: string }>).map(
      (column) => column.name,
    );
    expect(columns).toEqual(["id", "text", "created_at"]);
    expect(db.prepare(`SELECT "name", "checksum" FROM "_migrations"`).all()).toEqual([
      { name: "0001_note", checksum: readMigrations()[0]!.checksum },
    ]);
    db.close();
  });

  it("applies nothing on a second run and keeps what is stored", () => {
    const path = freshSiloPath();
    migrateSilo(path);
    const db = openSilo({ path });
    db.prepare(`INSERT INTO "note" ("id", "text", "created_at") VALUES (?, ?, ?)`).run(
      "n1",
      "Kept across a rerun.",
      "2026-12-05T10:00:00.000Z",
    );
    db.close();

    expect(migrateSilo(path)).toEqual({ applied: [], alreadyApplied: ["0001_note"], unknown: [], changed: [] });
    expect(migrateSilo(path)).toEqual({ applied: [], alreadyApplied: ["0001_note"], unknown: [], changed: [] });

    const again = openSilo({ path });
    expect(again.prepare(`SELECT COUNT(*) AS "n" FROM "note"`).get()).toEqual({ n: 1 });
    again.close();
  });

  it("reports a migration whose file changed, one it does not know, and applies a new one", () => {
    const path = freshSiloPath();
    const dir = mkdtempSync(join(tmpdir(), "seedling-test-"));
    writeFileSync(join(dir, "0001_a.sql"), `CREATE TABLE "a" ("id" TEXT PRIMARY KEY);`);
    writeFileSync(join(dir, "0002_b.sql"), `CREATE TABLE "b" ("id" TEXT PRIMARY KEY);`);
    expect(migrateSilo(path, { migrationsDir: dir }).applied).toEqual(["0001_a", "0002_b"]);

    const next = mkdtempSync(join(tmpdir(), "seedling-test-"));
    writeFileSync(join(next, "0001_a.sql"), `CREATE TABLE "a" ("id" TEXT PRIMARY KEY, "more" TEXT);`);
    writeFileSync(join(next, "0003_c.sql"), `CREATE TABLE "c" ("id" TEXT PRIMARY KEY);`);
    expect(migrateSilo(path, { migrationsDir: next })).toEqual({
      applied: ["0003_c"],
      alreadyApplied: ["0001_a"],
      unknown: ["0002_b"],
      changed: ["0001_a"],
    });
  });

  it("rolls a failed migration back and names it", () => {
    const path = freshSiloPath();
    const dir = mkdtempSync(join(tmpdir(), "seedling-test-"));
    writeFileSync(join(dir, "0001_bad.sql"), `CREATE TABLE "a" ("id" TEXT PRIMARY KEY); THIS IS NOT SQL;`);
    expect(() => migrateSilo(path, { migrationsDir: dir })).toThrow(/Migration "0001_bad" failed/);

    const db = new DatabaseSync(path);
    expect(db.prepare(`SELECT "name" FROM sqlite_master WHERE "name" = 'a'`).all()).toEqual([]);
    expect(db.prepare(`SELECT COUNT(*) AS "n" FROM "_migrations"`).get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("openSilo", () => {
  it("opens in WAL with a busy timeout and foreign keys on", () => {
    const path = freshSiloPath();
    migrateSilo(path);
    const db = openSilo({ path });
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("lets a second connection read while the first one writes", () => {
    const path = freshSiloPath();
    migrateSilo(path);
    const writer = openSilo({ path });
    const reader = openSilo({ path });
    writer.exec("BEGIN IMMEDIATE");
    writer.prepare(`INSERT INTO "note" ("id", "text", "created_at") VALUES ('n1', 'Half written.', '2026-12-05')`).run();
    expect(reader.prepare(`SELECT COUNT(*) AS "n" FROM "note"`).get()).toEqual({ n: 0 });
    writer.exec("COMMIT");
    expect(reader.prepare(`SELECT COUNT(*) AS "n" FROM "note"`).get()).toEqual({ n: 1 });
    writer.close();
    reader.close();
  });
});

describe("resolveDbPath", () => {
  it("takes the path from the environment when it is set", () => {
    expect(resolveDbPath({ SEEDLING_DB_PATH: " /somewhere/else/notes.db " })).toBe("/somewhere/else/notes.db");
  });

  it("falls back to the platform data folder", () => {
    const expected =
      process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "seedling", "seedling.db")
        : join("/data/home", "seedling", "seedling.db");
    expect(resolveDbPath({ XDG_DATA_HOME: "/data/home" })).toBe(expected);
  });

  it("points at a throwaway folder under test, never at a real silo", () => {
    expect(resolveDbPath()).toContain("seedling-test-");
  });
});
