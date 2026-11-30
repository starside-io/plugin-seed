import { surfaceFingerprint as fingerprintOf, type ToolRegistry } from "@seedling/kit";

import { readMigrations } from "./storage/migrate.js";
import { registry as defaultRegistry } from "./tools/index.js";

/**
 * This module's surface as a short hash: its tools and its migrations. The
 * host reports it on /health, and the desktop app compares it to decide
 * whether a running host can be reused. Called with no arguments everywhere
 * but in tests.
 */
export function surfaceFingerprint(registry: ToolRegistry = defaultRegistry, migrationsDir?: string): string {
  return fingerprintOf(registry, readMigrations(migrationsDir));
}
