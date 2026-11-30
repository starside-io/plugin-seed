import { defineTool, type ToolContext, type ToolDefinition } from "@seedling/kit";

import type { ModuleConfig } from "../config/index.js";
import type { Silo } from "../storage/client.js";

/** What this module's handlers receive: the kit's context over this silo and this config. */
export type Context = ToolContext<Silo, ModuleConfig>;

/** `defineTool` with the silo and config types filled in, so a tool states only its input and output. */
export function tool<Input, Output>(
  definition: ToolDefinition<Input, Output, Silo, ModuleConfig>,
): ToolDefinition<Input, Output, Silo, ModuleConfig> {
  return defineTool(definition);
}

/** A note as every tool answers it. */
export interface Note {
  id: string;
  text: string;
  createdAt: string;
}

export function noteOf(row: Record<string, unknown>): Note {
  return { id: String(row["id"]), text: String(row["text"]), createdAt: String(row["created_at"]) };
}
