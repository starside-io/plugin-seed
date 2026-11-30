import type { EventEmitter } from "node:events";

import type { DeliveryResult, FetchLike, HostPorts, Logger, ModuleApi } from "@seedling/kit";

import { openHostDb, resolveHostDbPath, type HostDb } from "./host-db.js";
import { LOGS_SETTING, createHostLogger, hostLogPath, type LogSource } from "./logging.js";
import { closeSilo, type HostModule } from "./module.js";
import { HostStore, createPorts } from "./ports/index.js";

/**
 * The mini-host itself: one process, two SQLite files, one module.
 *
 * It knows nothing about the module beyond what it is handed. Everything the
 * module can reach goes through the ports built here, so this host and a
 * larger one differ in what is behind the ports and in nothing else.
 */

export interface MiniHost {
  module: HostModule;
  api: ModuleApi;
  ports: HostPorts;
  /** The module's silo handle. The host holds it and never looks inside. */
  silo: unknown;
  host: HostDb;
  store: HostStore;
  /** This process's logger: host.log beside host.db, and the remote sink when it is on. */
  logger: Logger;
  /** In-process listeners: every event the module emits, after it commits. */
  emitter: EventEmitter;
  /** The module's config as a client should see it. */
  config(): unknown;
  /** The module's surface as a short hash, computed once. */
  fingerprint: string;
  /** The tool the review decision route calls, when the module has one. */
  decideTool: string | null;
  /**
   * Hands an event to the module, in this process. It is recorded in the feed
   * first, then delivered. There is no delivery across processes.
   */
  publish(name: string, payload: Record<string, unknown>): Promise<DeliveryResult>;
  siloPath: string;
  hostPath: string;
  logPath: string;
  close(): Promise<void>;
}

export interface MiniHostOptions {
  /** The module to host. */
  module: HostModule;
  /** The silo. Defaults to what the module's `resolveDbPath` answers for `env`. */
  dbPath?: string;
  /** host.db. Defaults to beside the silo, or SEEDLING_HOST_DB_PATH. */
  hostDbPath?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * The module's tool that decides a proposal. The review decision route
   * calls it with `{ proposalId, decision, confirmedByUser: true }`. Without
   * one the route marks the row in host.db and runs nothing.
   */
  decideTool?: string;
  /** Which process this is, for the log. Defaults to "host". */
  source?: LogSource;
  /** The remote log sink's request, for a test. */
  logFetch?: FetchLike;
}

export async function startMiniHost(options: MiniHostOptions): Promise<MiniHost> {
  const { module } = options;
  const env = options.env ?? process.env;
  const siloPath = options.dbPath ?? module.storage.resolveDbPath(env);
  const hostPath = options.hostDbPath ?? resolveHostDbPath(env, siloPath);

  // A file that is not there yet, or is behind, is brought up to date before
  // it is opened: an assistant driving this over stdio has no other way to
  // run a migration.
  const migration = (await module.storage.migrateSilo(siloPath)) as { changed?: unknown } | null | undefined;
  const changed = Array.isArray(migration?.changed) ? migration.changed.map(String) : [];
  if (changed.length > 0) {
    process.stderr.write(`Warning: ${changed.join(", ")} changed since it was applied to ${siloPath}.\n`);
  }

  const silo = await module.storage.openSilo({ path: siloPath });
  let host: HostDb;
  try {
    host = openHostDb(hostPath);
  } catch (error) {
    await closeSilo(silo);
    throw error;
  }
  const store = new HostStore(host);

  const logger = createHostLogger({
    source: options.source ?? "host",
    hostDbPath: hostPath,
    readRemote: () => store.readSetting(LOGS_SETTING),
    ...(options.logFetch ? { fetch: options.logFetch } : {}),
  });

  const { ports, emitter, readConfig } = createPorts({
    silo,
    store,
    ...(module.config ? { config: module.config } : {}),
  });
  // The module logs its own failed calls through this: the code, the tool
  // name and the stack frames.
  const api = module.activate(ports, { logger });

  return {
    module,
    api,
    ports,
    silo,
    host,
    store,
    logger,
    emitter,
    config: readConfig,
    fingerprint: module.surfaceFingerprint(),
    decideTool: options.decideTool ?? null,
    publish: async (name, payload) => {
      store.recordEvent(name, payload);
      return api.deliver({ name, payload });
    },
    siloPath,
    hostPath,
    logPath: hostLogPath(hostPath),
    close: async () => {
      // The remote sink reads its setting from host.db, so it finishes first.
      await logger.flush();
      host.close();
      await closeSilo(silo);
    },
  };
}
