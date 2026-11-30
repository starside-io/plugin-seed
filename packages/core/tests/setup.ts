import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every path environment variable points at a throwaway folder before any test
 * runs, so no test can reach a real data file on this machine.
 */
const root = mkdtempSync(join(tmpdir(), "seedling-test-"));

process.env["SEEDLING_DB_PATH"] = join(root, "seedling.db");
process.env["SEEDLING_HOST_DB_PATH"] = join(root, "host.db");
process.env["SEEDLING_UI_DIR"] = join(root, "ui");
process.env["SEEDLING_APP_DIR"] = join(root, "apps");
process.env["XDG_DATA_HOME"] = join(root, "data");
