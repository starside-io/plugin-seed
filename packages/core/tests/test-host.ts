import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

import type { AuditEntry, HostPorts, InvokeOptions, ModuleApi, QueuedProposal } from "@seedling/kit";

import { DEFAULT_CONFIG, parseConfig, type ModuleConfig } from "../src/config/index.js";
import { activate } from "../src/module.js";
import { migrateSilo, openSilo, resolveDbPath, type Silo } from "../src/storage/index.js";

/**
 * A host made of nothing but records: a real migrated silo in the OS temp
 * directory, and a port kept in process for every outward thing the module
 * can reach, each one keeping what it was asked to do. Tool tests and the
 * gates assert against these.
 *
 * The optional ports (models, connectors, privacy) are absent, because a tool
 * has to behave without them. Every name in these tests is invented.
 */
export interface TestHost {
  api: ModuleApi;
  ports: HostPorts<Silo, ModuleConfig>;
  db: Silo;
  path: string;
  audit: AuditEntry[];
  events: Array<{ name: string; payload: Record<string, unknown> }>;
  proposals: QueuedProposal[];
  /** The stored config, as a host would keep it: plain JSON, not yet validated. */
  config: Record<string, unknown>;
  /** Calls a tool as a transport would. */
  invoke<T = unknown>(name: string, input?: unknown, options?: InvokeOptions): Promise<T>;
  close(): void;
}

/** A silo path of its own under the folder tests/setup.ts made. */
export function freshSiloPath(): string {
  return join(dirname(resolveDbPath()), `silo-${randomUUID()}`, "seedling.db");
}

export function testHost(options: { config?: Record<string, unknown> } = {}): TestHost {
  const path = freshSiloPath();
  migrateSilo(path);
  const db = openSilo({ path });

  const host: TestHost = {
    api: undefined as unknown as ModuleApi,
    ports: undefined as unknown as HostPorts<Silo, ModuleConfig>,
    db,
    path,
    audit: [],
    events: [],
    proposals: [],
    config: { ...DEFAULT_CONFIG, ...(options.config ?? {}) },
    invoke: async <T>(name: string, input: unknown = {}, invokeOptions: InvokeOptions = {}) =>
      (await host.api.invoke(name, input, invokeOptions)) as T,
    close: () => db.close(),
  };

  host.ports = {
    storage: { silo: () => db },
    review: {
      propose: async (proposal) => {
        const id = `proposal-${host.proposals.length + 1}`;
        host.proposals.push({
          ...proposal,
          id,
          state: "pending",
          createdAt: new Date().toISOString(),
          decidedAt: null,
        });
        return { id };
      },
      list: async (state = "pending") =>
        host.proposals.filter((row) => state === "all" || row.state === state),
      get: async (id) => host.proposals.find((row) => row.id === id) ?? null,
      decide: async (id, state) => {
        const row = host.proposals.find((entry) => entry.id === id);
        if (!row || row.state !== "pending") return false;
        row.state = state;
        row.decidedAt = new Date().toISOString();
        return true;
      },
    },
    bus: {
      emit: (name, payload) => {
        host.events.push({ name, payload });
      },
    },
    audit: {
      log: async (entry) => {
        host.audit.push(entry);
      },
    },
    settings: {
      get: async () => host.config as ModuleConfig,
      set: async (patch) => {
        host.config = { ...host.config, ...patch };
        return parseConfig(host.config);
      },
    },
    refs: {
      resolve: async (ref) => ({ status: "unavailable", ref, reason: "No other module is installed." }),
    },
  };

  host.api = activate(host.ports);
  return host;
}

/** Every string in every audit line, for asserting that no text reached the audit. */
export function auditStrings(host: TestHost): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  for (const entry of host.audit) walk({ ...entry, at: undefined });
  return out;
}
