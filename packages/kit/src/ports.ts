/**
 * The only thing a module knows about a host.
 *
 * Everything that reaches outside the silo is here. A module that holds this
 * interface runs on the mini-host, on a host kernel, or on a test double, and
 * cannot tell the difference.
 *
 * module.json lists storage, review, bus, audit, settings and refs as
 * required, and models, connectors and privacy as optional. The optional ones
 * are optional here too, so a tool that wants one says what it does without
 * it rather than assuming it.
 *
 * `Db` is the module's own silo handle and `Config` its own settings shape.
 * The kit never looks inside either. A host that serves any module leaves
 * both at `unknown`.
 *
 * What is deliberately absent: a network client, a filesystem, and any way to
 * reach another module's data.
 */
export interface HostPorts<Db = unknown, Config = unknown> {
  storage: StoragePort<Db>;
  review: ReviewPort;
  bus: BusPort;
  audit: AuditPort;
  settings: SettingsPort<Config>;
  refs: RefsPort;
  models?: ModelsPort;
  connectors?: ConnectorsPort;
  privacy?: PrivacyPort;
}

/**
 * The silo, and nothing else. The module opened it (a `node:sqlite` database,
 * a Prisma client, anything), the host holds it, and this hands it back.
 */
export interface StoragePort<Db = unknown> {
  silo(): Db;
}

/** A write an assistant wants, waiting for the owner to confirm or discard. */
export interface Proposal {
  /** The tool that would run on confirmation. */
  tool: string;
  /** The record the proposal is about, when it is about one that exists. */
  subjectId?: string | null;
  payload: unknown;
  /** One line the host can render without understanding the payload. */
  summary?: string;
  /**
   * Proposals drafted together share a group, so the host can show them under
   * one heading. Each one is still confirmed on its own: a group is a
   * heading, not a transaction.
   */
  group?: ProposalGroup;
}

export interface ProposalGroup {
  id: string;
  /** What the group is, in one line. */
  title: string;
  /** A longer line under the title. */
  detail?: string;
  /** Whatever the drafter needs to read back later. The host stores it as is. */
  meta?: Record<string, unknown>;
}

export type ProposalState = "pending" | "confirmed" | "discarded";

/** A proposal as the queue holds it. */
export interface QueuedProposal extends Proposal {
  id: string;
  state: ProposalState;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * The review queue. The host owns it (it lives in host.db, never in the
 * silo), and the module reads and decides through it, so any assistant can
 * propose a write and the owner can confirm it, with the same gates either way.
 */
export interface ReviewPort {
  propose(proposal: Proposal): Promise<{ id: string }>;
  list(state?: ProposalState | "all"): Promise<QueuedProposal[]>;
  get(id: string): Promise<QueuedProposal | null>;
  /** Marks a pending proposal. False when it was not pending. */
  decide(id: string, state: "confirmed" | "discarded"): Promise<boolean>;
  /**
   * Takes a pending proposal for this caller to decide, so two processes over
   * the same queue cannot both run its write. True when this caller holds it
   * now. Optional: without it a decision runs unclaimed, which is safe with
   * one process and only then.
   */
  claim?(id: string): Promise<boolean>;
  /** Lets go of a claim this caller took, decided or not. */
  release?(id: string): Promise<void>;
}

export interface BusPort {
  /**
   * Emitted after the transaction commits, never before. The registry queues
   * what a handler emits and calls this once the handler has returned.
   * Payloads carry ids and counts, never module content.
   */
  emit(name: string, payload: Record<string, unknown>): void | Promise<void>;
}

/**
 * The handles one call touched, in named lists: `{ noteIds: ["..."] }`. Plain
 * ids, never text. The registry drops anything that does not look like an id.
 */
export type AuditIds = Record<string, string[]>;

export interface AuditEntry {
  tool: string;
  /** read, write, or needs-ok, as the registry classifies the tool. */
  kind: string;
  at: Date;
  /** What the call touched, by id. */
  ids?: AuditIds;
  /** Counts, flags and refusal codes only. Never module content. */
  detail?: Record<string, unknown>;
}

/** Append only. Never updated, never deleted by the module. */
export interface AuditPort {
  log(entry: AuditEntry): Promise<void>;
}

export interface SettingsPort<Config = unknown> {
  /** The module's config as the host stores it. The module validates it. */
  get(): Promise<Config>;
  set(patch: Partial<Config>): Promise<Config>;
  /** Host level values that are not config. Optional. */
  values?: SettingsValuesPort;
}

/** A small key value store the host keeps beside the settings. Values are JSON. */
export interface SettingsValuesPort {
  /** Undefined when the key was never set. */
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export type RefResolution =
  | { status: "resolved"; ref: string; label: string; detail?: Record<string, unknown> }
  | { status: "unavailable"; ref: string; reason: string };

/**
 * Resolves `module://<module>/...` URIs that point into another module.
 * Anything it cannot resolve comes back `unavailable`, which a tool renders
 * rather than fails on.
 */
export interface RefsPort {
  resolve(ref: string): Promise<RefResolution>;
}

/** Embeddings only. A module never asks a model to complete anything. */
export interface ModelsPort {
  /** One vector per text, in order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** One normalized item handed over by a connector. */
export interface ConnectorItem {
  id: string;
  payload: unknown;
}

export interface ConnectorPull {
  items: ConnectorItem[];
  cursor?: string | null;
}

/** The connectors module.json declares under `permissions.connectors`. */
export interface ConnectorsPort {
  pull(connector: string, cursor?: string | null): Promise<ConnectorPull>;
  /** Hands a connector something to write on the host's side. Optional. */
  push?(connector: string, payload: unknown): Promise<unknown>;
}

/** Pass-through by default. Nothing here should look like protection that is not there. */
export interface PrivacyPort {
  redact(text: string): string;
}
