import type { Logger } from "./logger.js";
import type { HostPorts } from "./ports.js";
import {
  invokeTool,
  type AnyTool,
  type InvokeOptions,
  type ToolKind,
  type ToolRegistry,
} from "./registry.js";

/** An event the host's bus hands to a module that listens for it. */
export interface ModuleEvent {
  name: string;
  payload: Record<string, unknown>;
}

/** What a module did with a delivered event, in ids and counts. */
export interface DeliveryResult {
  /** False when the module has no listener for this event. */
  handled: boolean;
  detail?: Record<string, unknown>;
}

/**
 * What a host gets when it installs a module. The ports go in, a tool surface
 * comes out, and nothing else crosses the boundary.
 */
export interface ModuleApi {
  /** Every tool, with its zod input schema, for a transport to register. */
  readonly tools: readonly AnyTool[];
  /** Name, title, kind and one line each. No schemas, for a listing. */
  describe(): Array<{ name: string; title: string; kind: ToolKind; summary: string }>;
  /** Validated, run and audited. `options.session` says where the caller is working. */
  invoke(name: string, input: unknown, options?: InvokeOptions): Promise<unknown>;
  /**
   * The host's bus delivers each event the module listens to here, after the
   * emitting side has committed.
   */
  deliver(event: ModuleEvent, options?: { now?: Date }): Promise<DeliveryResult>;
}

export interface ActivateOptions {
  /** Failed tool calls are logged here unless a call passes its own logger. */
  logger?: Logger;
}

/** The function a module exports: the ports go in, the surface comes out. */
export type Activate = (ports: HostPorts, options?: ActivateOptions) => ModuleApi;

export interface ModuleOptions {
  /** The module's listener. Without one every delivery answers `handled: false`. */
  deliver?: (
    ports: HostPorts,
    event: ModuleEvent,
    options: { now?: Date },
  ) => Promise<DeliveryResult | void> | DeliveryResult | void;
  /** Validates the stored config for every call. See `InvokeOptions.parseConfig`. */
  parseConfig?: (raw: unknown) => unknown;
}

/**
 * Builds a module's `activate` from its registry. A module calls this once
 * and exports the result.
 */
export function createModule(registry: ToolRegistry, options: ModuleOptions = {}): Activate {
  return (ports, activation = {}) => ({
    tools: registry.tools,
    describe: () =>
      registry.tools.map((tool) => ({
        name: tool.name,
        title: tool.title,
        kind: tool.kind,
        summary: tool.summary,
      })),
    invoke: (name, input, invokeOptions = {}) =>
      invokeTool(registry, ports, name, input, {
        ...(activation.logger ? { logger: activation.logger } : {}),
        ...(options.parseConfig ? { parseConfig: options.parseConfig } : {}),
        ...invokeOptions,
      }),
    deliver: async (event, deliverOptions = {}) => {
      if (!options.deliver) return { handled: false };
      return (await options.deliver(ports, event, deliverOptions)) ?? { handled: true };
    },
  });
}
