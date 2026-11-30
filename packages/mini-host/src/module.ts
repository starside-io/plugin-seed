import type { Activate } from "@seedling/kit";

/**
 * The module, as this host is handed it. The host imports no module: whoever
 * starts it (the CLI) passes one in, and everything the host knows about it
 * is here.
 */
export interface HostModule {
  /** The module's id, as module.json has it. */
  id: string;
  /** The ports go in, the tool surface comes out. */
  activate: Activate;
  /** The module's tools and migrations as a short hash, for /health and host.lock. */
  surfaceFingerprint(): string;
  storage: ModuleStorage;
  /** How the module reads its own config. Optional: without it the stored JSON is the config. */
  config?: ModuleConfigHooks;
}

/**
 * The silo is the module's: the host asks where it is, has it brought up to
 * date, has it opened, and holds the handle without looking inside.
 */
export interface ModuleStorage {
  resolveDbPath(env?: NodeJS.ProcessEnv): string;
  /**
   * Brings the file up to date. When the answer carries `changed`, the names
   * of migrations edited after they were applied, the host warns about them.
   */
  migrateSilo(path: string): unknown | Promise<unknown>;
  openSilo(options: { path: string }): unknown | Promise<unknown>;
}

export interface ModuleConfigHooks {
  /** The config a client sees: the stored JSON with defaults filled in. Must not throw. */
  parse?(raw: unknown): unknown;
  /** Throws, with a sentence the owner can read, when the config is not acceptable. */
  validate?(raw: unknown): unknown;
}

/** Closes a silo with whatever it has for that: `close` or `$disconnect`. */
export async function closeSilo(silo: unknown): Promise<void> {
  if (typeof silo !== "object" || silo === null) return;
  const handle = silo as { close?: unknown; $disconnect?: unknown };
  if (typeof handle.close === "function") await (handle.close as () => unknown).call(silo);
  else if (typeof handle.$disconnect === "function") await (handle.$disconnect as () => unknown).call(silo);
}
