import { z } from "zod";

/**
 * The module's settings, as config.schema.json at the repository root
 * describes them. The host stores them as plain JSON under `module.config`
 * and this is what validates them on every call.
 */
export const ModuleConfig = z.object({
  /** How many notes `sample.list` answers when the caller gives no limit. */
  listLimit: z.number().int().min(1).max(500).default(50),
});

export type ModuleConfig = z.infer<typeof ModuleConfig>;

export const DEFAULT_CONFIG: ModuleConfig = ModuleConfig.parse({});

/**
 * What a handler sees. A stored value that no longer fits the schema falls
 * back to the defaults, key by key, so one bad setting cannot stop every tool.
 */
export function parseConfig(raw: unknown): ModuleConfig {
  const whole = ModuleConfig.safeParse(raw ?? {});
  if (whole.success) return whole.data;

  const config: Record<string, unknown> = { ...DEFAULT_CONFIG };
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      const one = ModuleConfig.safeParse({ [key]: value });
      if (one.success && key in one.data) config[key] = one.data[key as keyof ModuleConfig];
    }
  }
  return config as ModuleConfig;
}
