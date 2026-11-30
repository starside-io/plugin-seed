import type { AuditEntry, HostPorts, QueuedProposal } from "../src/index.js";

/**
 * Ports made of nothing but records: each one keeps what it was asked to do,
 * so a test can assert against it. The silo is a plain object, because the
 * kit never looks inside one.
 */
export interface TestPorts {
  ports: HostPorts;
  silo: { name: string };
  audit: AuditEntry[];
  events: Array<{ name: string; payload: Record<string, unknown> }>;
  proposals: QueuedProposal[];
  config: Record<string, unknown>;
}

export function testPorts(config: Record<string, unknown> = {}): TestPorts {
  const host: TestPorts = {
    ports: undefined as unknown as HostPorts,
    silo: { name: "test-silo" },
    audit: [],
    events: [],
    proposals: [],
    config: { ...config },
  };

  host.ports = {
    storage: { silo: () => host.silo },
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
      get: async () => host.config,
      set: async (patch) => {
        host.config = { ...host.config, ...(patch as Record<string, unknown>) };
        return host.config;
      },
    },
    refs: {
      resolve: async (ref) => ({ status: "unavailable", ref, reason: "No other module is installed." }),
    },
  };

  return host;
}
