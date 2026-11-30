import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

import type {
  AuditPort,
  BusPort,
  HostPorts,
  QueuedProposal,
  RefsPort,
  ReviewPort,
  SettingsPort,
  SettingsValuesPort,
  StoragePort,
} from "@seedling/kit";

import type { ModuleConfigHooks } from "../module.js";
import { HostStore, type ProposalRow } from "./host-store.js";

export * from "./host-store.js";

/** The setting the module's config is stored under, as plain JSON. */
export const CONFIG_SETTING = "module.config";

export interface PortsOptions {
  /** The module's silo, as its own `openSilo` answered it. The host never looks inside. */
  silo: unknown;
  store: HostStore;
  /** In-process listeners for the bus. The feed reads host.db instead. */
  emitter?: EventEmitter;
  /** The module's own reading of its config. Without one the stored JSON is the config. */
  config?: ModuleConfigHooks;
}

export interface MiniHostPorts {
  ports: HostPorts;
  emitter: EventEmitter;
  /** The config as a client should see it: stored, then read by the module when it gave a reader. */
  readConfig(): unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every port a module can reach, over one silo and one host.db.
 *
 * The optional ports (models, connectors, privacy) are left out: this host
 * computes no embeddings, pulls from nothing and redacts nothing, and a port
 * that only looked like it did would be worse than none. A plugin that needs
 * one adds it here.
 */
export function createPorts(options: PortsOptions): MiniHostPorts {
  const { silo, store } = options;
  const emitter = options.emitter ?? new EventEmitter();

  const stored = (): Record<string, unknown> => {
    const value = store.readSetting(CONFIG_SETTING);
    return isRecord(value) ? value : {};
  };

  const readConfig = (): unknown => (options.config?.parse ? options.config.parse(stored()) : stored());

  const storage: StoragePort = { silo: () => silo };

  const values: SettingsValuesPort = {
    get: async (key) => store.readValue(key),
    set: async (key, value) => {
      store.writeValue(key, value);
    },
  };

  const settings: SettingsPort = {
    // As stored. The module validates it on every call.
    get: async () => stored(),
    set: async (patch) => {
      if (!isRecord(patch)) throw new Error("Expected a JSON object of settings to change.");
      const next = { ...stored(), ...patch };
      // The module's validator throws on a value it will not accept, and
      // nothing is stored then.
      options.config?.validate?.(next);
      store.writeSetting(CONFIG_SETTING, next);
      return readConfig();
    },
    values,
  };

  const holder = `${process.pid}:${randomUUID()}`;

  const queued = (row: ProposalRow): QueuedProposal => ({
    id: row.id,
    tool: row.tool,
    subjectId: row.subjectId,
    payload: row.payload,
    ...(row.summary === null ? {} : { summary: row.summary }),
    ...(row.group === null ? {} : { group: row.group }),
    state: row.state,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
  });

  const review: ReviewPort = {
    propose: async (proposal) => store.propose(proposal),
    list: async (state = "pending") => store.listProposals(state).map(queued),
    get: async (id) => {
      const row = store.getProposal(id);
      return row ? queued(row) : null;
    },
    decide: async (id, state) => store.decideProposal(id, state),
    // One holder per host instance: another process, or another instance in
    // this one, sees the proposal as taken until this one lets go.
    claim: async (id) => store.claimProposal(id, holder),
    release: async (id) => store.releaseProposal(id, holder),
  };

  const bus: BusPort = {
    emit: (name, payload) => {
      // The registry calls this once the handler has returned, so after its
      // writes committed: the feed never shows an event for a write that did
      // not land.
      store.recordEvent(name, payload);
      emitter.emit(name, payload);
      emitter.emit("*", { name, payload });
    },
  };

  const audit: AuditPort = {
    log: async (entry) => {
      store.logAudit(entry);
    },
  };

  // This host holds one module, so a reference into another one has nothing
  // behind it. A tool renders "unavailable" rather than failing on it.
  const refs: RefsPort = {
    resolve: async (ref) => ({
      status: "unavailable",
      ref: ref.trim(),
      reason: "This host holds one module. References into another module are not reachable from it.",
    }),
  };

  const ports: HostPorts = { storage, review, bus, audit, settings, refs };

  return { ports, emitter, readConfig };
}
