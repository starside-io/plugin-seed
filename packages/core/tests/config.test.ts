import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, ModuleConfig, parseConfig } from "../src/index.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const schema = JSON.parse(readFileSync(join(repoRoot, "config.schema.json"), "utf8")) as {
  properties: Record<string, { default?: unknown; minimum?: number; maximum?: number }>;
};

describe("ModuleConfig", () => {
  it("has the same keys and defaults as config.schema.json", () => {
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(ModuleConfig.shape).sort());
    const defaults = Object.fromEntries(
      Object.entries(schema.properties).map(([key, property]) => [key, property.default]),
    );
    expect(defaults).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG).toEqual({ listLimit: 50 });
  });

  it("holds the bounds config.schema.json states", () => {
    const { minimum, maximum } = schema.properties["listLimit"]!;
    expect(ModuleConfig.safeParse({ listLimit: minimum }).success).toBe(true);
    expect(ModuleConfig.safeParse({ listLimit: maximum }).success).toBe(true);
    expect(ModuleConfig.safeParse({ listLimit: minimum! - 1 }).success).toBe(false);
    expect(ModuleConfig.safeParse({ listLimit: maximum! + 1 }).success).toBe(false);
  });

  it("parses what a host stores, falling back to the default for a value that does not fit", () => {
    expect(parseConfig(undefined)).toEqual({ listLimit: 50 });
    expect(parseConfig(null)).toEqual({ listLimit: 50 });
    expect(parseConfig({})).toEqual({ listLimit: 50 });
    expect(parseConfig({ listLimit: 12 })).toEqual({ listLimit: 12 });
    expect(parseConfig({ listLimit: "twelve" })).toEqual({ listLimit: 50 });
    expect(parseConfig({ listLimit: 9000, unknownKey: 1 })).toEqual({ listLimit: 50 });
    expect(parseConfig("nonsense")).toEqual({ listLimit: 50 });
  });
});
