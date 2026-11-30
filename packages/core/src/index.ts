export { activate, MODULE_ID } from "./module.js";
export { surfaceFingerprint } from "./fingerprint.js";
export { MODULE_EVENTS, NOTE_ADDED } from "./events.js";
export { DEFAULT_CONFIG, ModuleConfig, parseConfig } from "./config/index.js";
export { add, clear, list, registry, type Context, type Note } from "./tools/index.js";
export * as storage from "./storage/index.js";
export {
  DATA_DIR_NAME,
  DB_FILE_NAME,
  DB_PATH_ENV,
  defaultMigrationsDir,
  migrateSilo,
  openSilo,
  readMigrations,
  resolveDataDir,
  resolveDbPath,
  type MigrateResult,
  type Migration,
  type OpenSiloOptions,
  type Silo,
} from "./storage/index.js";
