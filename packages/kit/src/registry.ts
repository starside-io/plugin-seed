import type { z } from "zod";

import type { Logger } from "./logger.js";
import type { AuditIds, HostPorts } from "./ports.js";

/**
 * One registry, every transport. POST /rpc, the stdio MCP server and the
 * plugin hooks all come through invokeTool, so they hit the same handlers
 * with the same validation and the same audit line. The UI gets no privileged
 * path: anything it can do, an assistant can do.
 */

export type ToolKind = "read" | "write" | "needs-ok";

/**
 * Where the caller says it is working. The transport fills it. Every field
 * may be null: a call with no session is a global one.
 */
export interface SessionInfo {
  /** The working session's id. */
  id: string | null;
  /** The session's working folder, absolute, as the caller saw it. */
  folder: string | null;
  /** The agent's name, as the caller gives it. */
  agent: string | null;
}

export const NO_SESSION: SessionInfo = Object.freeze({
  id: null,
  folder: null,
  agent: null,
});

/** What every handler receives. */
export interface ToolContext<Db = unknown, Config = unknown> {
  ports: HostPorts<Db, Config>;
  /** The module's silo handle, as `ports.storage.silo()` answers it. */
  db: Db;
  /** The module's config for this call, already validated when the module gave a parser. */
  config: Config;
  /** Fixed for the whole call, so two reads inside one handler agree. Tests pin it. */
  now: Date;
  session: SessionInfo;
  /** Who a write made by this call is attributed to: "user", "proposal:<id>". */
  actor: string;
  /**
   * Queues an event. The registry emits the queue once the handler has
   * returned, so after every transaction it awaited has committed, and drops
   * it when the handler throws. Payloads carry ids and counts, never content.
   */
  emit(name: string, payload: Record<string, unknown>): void;
  /**
   * Runs another tool through the registry, validated and audited like any
   * call, in the same session and at the same now. No handler reaches past
   * the registry to another handler's body.
   */
  invoke(name: string, input: unknown, options?: { actor?: string }): Promise<unknown>;
}

export interface ToolDefinition<Input = unknown, Output = unknown, Db = unknown, Config = unknown> {
  /** Namespaced, as the manifest lists it: "<moduleId>.<verb>". */
  name: string;
  title: string;
  kind: ToolKind;
  summary: string;
  input: z.ZodType<Input, z.ZodTypeDef, unknown>;
  handler(ctx: ToolContext<Db, Config>, input: Input): Promise<Output>;
  /**
   * The ids this call touched, for the audit line. `result` is undefined when
   * the call failed. Anything that does not look like an id is dropped by the
   * registry before it is logged.
   */
  auditIds?(input: Input, result: Output | undefined): AuditIds | undefined;
}

export type ToolErrorCode =
  | "unknown_tool"
  | "invalid_input"
  | "not_found"
  | "refused"
  | "conflict"
  | "unavailable"
  | "not_implemented";

/** A refusal the caller can act on, as opposed to an unexpected failure. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly detail?: unknown;

  constructor(code: ToolErrorCode, message: string, detail?: unknown) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export function defineTool<Input, Output, Db = unknown, Config = unknown>(
  definition: ToolDefinition<Input, Output, Db, Config>,
): ToolDefinition<Input, Output, Db, Config> {
  return definition;
}

/**
 * Any tool, as the registry holds it. The registry never looks at a tool's
 * input, output, silo or config types: the zod schema is the check at run time.
 */
export type AnyTool = ToolDefinition<any, any, any, any>;

export interface ToolRegistry {
  readonly tools: readonly AnyTool[];
  byName(name: string): AnyTool | undefined;
  names(): string[];
}

export function createRegistry(definitions: readonly AnyTool[]): ToolRegistry {
  const byName = new Map<string, AnyTool>();
  for (const definition of definitions) {
    if (byName.has(definition.name)) {
      throw new Error(`Two tools are named "${definition.name}"`);
    }
    byName.set(definition.name, definition);
  }

  return {
    tools: definitions,
    byName: (name) => byName.get(name),
    names: () => [...byName.keys()],
  };
}

/** MCP tool names avoid dots, which some clients reject: a.b becomes a_b. */
export function mcpName(toolName: string): string {
  return toolName.replace(/\./g, "_");
}

/** The registry name an MCP name stands for, or undefined. */
export function fromMcpName(registry: ToolRegistry, name: string): string | undefined {
  return registry.tools.find((tool) => mcpName(tool.name) === name)?.name;
}

export interface InvokeOptions {
  /** Pinned by tests. Defaults to the moment the call starts. */
  now?: Date;
  /** Where the caller is working. Missing fields are null. */
  session?: Partial<SessionInfo>;
  /** Defaults to "user". A decision on a proposal passes "proposal:<id>". */
  actor?: string;
  /**
   * Failed calls are logged here: the code, the tool name and the stack
   * frames. Never the input, the output or the error message.
   */
  logger?: Logger;
  /**
   * Turns what `ports.settings.get()` answers into the config a handler sees.
   * A module passes its zod parse here, so a host can store plain JSON.
   */
  parseConfig?: (raw: unknown) => unknown;
}

function sessionOf(input: Partial<SessionInfo> | undefined): SessionInfo {
  return {
    id: input?.id ?? null,
    folder: input?.folder ?? null,
    agent: input?.agent ?? null,
  };
}

/**
 * Validate, run, audit. Every call to a known tool is audited whatever its
 * outcome, because an attempt that was refused is the half worth being able
 * to read back.
 */
export async function invokeTool(
  registry: ToolRegistry,
  ports: HostPorts,
  name: string,
  rawInput: unknown,
  options: InvokeOptions = {},
): Promise<unknown> {
  const { logger } = options;
  const tool = registry.byName(name);
  if (!tool) {
    const error = new ToolError("unknown_tool", `No tool named "${name}"`);
    // The name is whatever the caller sent, so it stays out of the log.
    logger?.warn("tool.failed", { code: error.code, error });
    throw error;
  }

  const now = options.now ?? new Date();
  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    await audit(ports, tool, now, undefined, { refused: "invalid_input" });
    const error = new ToolError("invalid_input", `${tool.name} was called with invalid input`, {
      issues: parsed.error.issues,
    });
    logger?.warn("tool.failed", { code: error.code, tool: tool.name, error });
    throw error;
  }

  const input: unknown = parsed.data;
  const session = sessionOf(options.session);
  const actor = options.actor ?? "user";
  const queued: Array<{ name: string; payload: Record<string, unknown> }> = [];

  let result: unknown;
  try {
    const stored = await ports.settings.get();
    const ctx: ToolContext = {
      ports,
      db: ports.storage.silo(),
      config: options.parseConfig ? options.parseConfig(stored) : stored,
      now,
      session,
      actor,
      emit: (event, payload) => {
        queued.push({ name: event, payload });
      },
      invoke: (next, nextInput, nested) =>
        invokeTool(registry, ports, next, nextInput, {
          now,
          session,
          actor: nested?.actor ?? actor,
          ...(logger ? { logger } : {}),
          ...(options.parseConfig ? { parseConfig: options.parseConfig } : {}),
        }),
    };
    result = await tool.handler(ctx, input);
    for (const event of queued) await ports.bus.emit(event.name, event.payload);
  } catch (error) {
    const expected = error instanceof ToolError;
    const code = expected ? error.code : "failed";
    await audit(ports, tool, now, safeIds(tool, input, undefined), { refused: code });
    logger?.log(expected ? "warn" : "error", "tool.failed", { code, tool: tool.name, error });
    throw error;
  }

  await audit(ports, tool, now, safeIds(tool, input, result), auditDetail(result));
  return result;
}

/** A host id or a uuid: no spaces, no prose. */
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * The ids a tool reports, filtered to what an id can look like. A tool that
 * hands back a title by mistake logs nothing for it.
 */
function safeIds(tool: AnyTool, input: unknown, result: unknown): AuditIds | undefined {
  let raw: unknown;
  try {
    raw = tool.auditIds?.(input, result);
  } catch {
    raw = undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;

  const ids: AuditIds = {};
  for (const [key, values] of Object.entries(raw as Record<string, unknown>)) {
    if (!ID_PATTERN.test(key) || !Array.isArray(values)) continue;
    const kept = values.filter(
      (value): value is string => typeof value === "string" && ID_PATTERN.test(value),
    );
    if (kept.length > 0) ids[key] = [...new Set(kept)];
  }
  return Object.keys(ids).length > 0 ? ids : undefined;
}

/**
 * What goes in the audit line from a result. Counts and flags only: numbers
 * and booleans at the top level, and the length of each array. No string is
 * ever copied, so no content lands in the audit.
 */
function auditDetail(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== "object") return undefined;
  const detail: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result as Record<string, unknown>)) {
    if (typeof value === "number" || typeof value === "boolean") detail[key] = value;
    else if (Array.isArray(value)) detail[`${key}Count`] = value.length;
  }
  return Object.keys(detail).length > 0 ? detail : undefined;
}

async function audit(
  ports: HostPorts,
  tool: AnyTool,
  at: Date,
  ids: AuditIds | undefined,
  detail?: Record<string, unknown>,
): Promise<void> {
  await ports.audit.log({
    tool: tool.name,
    kind: tool.kind,
    at,
    ...(ids ? { ids } : {}),
    ...(detail ? { detail } : {}),
  });
}
