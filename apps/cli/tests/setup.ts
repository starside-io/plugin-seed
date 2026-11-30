import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every path environment variable points at a throwaway folder before any
 * test runs, so no test can reach a real data file on this machine: not the
 * silo, not host.db, not Claude Code's own folder, not ~/Applications.
 */
const root = mkdtempSync(join(tmpdir(), "seedling-test-"));

process.env["SEEDLING_DB_PATH"] = join(root, "seedling.db");
process.env["SEEDLING_HOST_DB_PATH"] = join(root, "host.db");
process.env["SEEDLING_UI_DIR"] = join(root, "ui");
process.env["SEEDLING_APP_DIR"] = join(root, "apps");
process.env["XDG_DATA_HOME"] = join(root, "data");
process.env["CLAUDE_CONFIG_DIR"] = join(root, "claude");

// A test says for itself which port, parent and session it runs under.
delete process.env["SEEDLING_PORT"];
delete process.env["SEEDLING_PARENT_PID"];
delete process.env["SEEDLING_SESSION_ID"];
delete process.env["SEEDLING_AGENT"];
delete process.env["CLAUDE_CODE_SESSION_ID"];
